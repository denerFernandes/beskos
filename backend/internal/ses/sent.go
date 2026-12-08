package ses

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// --- Sends per configuration set, for the daily sending limit -----------------------------------
//
// WHAT THE NUMBER IS. The VDM `SEND` metric, filtered by the CONFIGURATION_SET dimension. Per the
// SES API reference (BatchGetMetricDataQuery), SEND counts "emails sent eligible for tracking in
// the VDM dashboard", and that excludes emails addressed to more than one recipient and emails to
// the mailbox simulator. The VDM dashboard guide says the same of every VDM metric: messages with
// several recipients are not counted at all. So for the mail it does count, one message is one
// recipient, which matches our counter's unit (recipients); a message with several recipients in
// one SMTP transaction counts ZERO. DELIVERY has the same exclusion and also drops bounced
// attempts, so it is no closer. The figure is therefore a LOWER bound of what SES sent.

// MetricBatchLimit is the most queries BatchGetMetricData accepts in one request (API reference:
// "Maximum number of 10 items").
const MetricBatchLimit = 10

// SentByConfigSet returns the VDM SEND total of each configuration set over [from, until), and,
// separately, the sets that could not be read. A set missing from both maps was not asked for.
//
// The sets are sent ceil(len/10) requests at a time, sequentially: the API allows 16 requests and
// 160 queries per second, which a sequential loop does not reach. A request that fails marks every
// set in it as failed; an error SES reports for one query marks only that set.
//
// SES only answers for whole days, midnight to midnight UTC (a partial-day interval gets HTTP 400;
// see cmd/worker/reputation.go), so from and until must sit on UTC midnights.
func (c *Client) SentByConfigSet(ctx context.Context, sets []string, from, until time.Time) (map[string]int64, map[string]error) {
	sent := make(map[string]int64, len(sets))
	failed := make(map[string]error)
	for start := 0; start < len(sets); start += MetricBatchLimit {
		chunk := sets[start:min(start+MetricBatchLimit, len(sets))]
		body, _ := json.Marshal(map[string]any{"Queries": sendQueries(chunk, from, until)})
		status, out, err := c.do(ctx, http.MethodPost, "/v2/email/metrics/batch", body)
		if err == nil && status != http.StatusOK {
			err = fmt.Errorf("ses send metrics: HTTP %d: %s", status, out)
		}
		if err != nil {
			for _, s := range chunk {
				failed[s] = err
			}
			continue
		}
		chunkSent, chunkFailed := parseSendResults(out, chunk, from, until)
		for s, n := range chunkSent {
			sent[s] = n
		}
		for s, e := range chunkFailed {
			failed[s] = e
		}
	}
	return sent, failed
}

// sendQueries builds one SEND query per configuration set. The query Id is the set's position in
// the chunk, because a set name is not guaranteed to be a valid Id and positions are.
func sendQueries(sets []string, from, until time.Time) []map[string]any {
	queries := make([]map[string]any, 0, len(sets))
	for i, s := range sets {
		queries = append(queries, map[string]any{
			"Id":         "q" + strconv.Itoa(i),
			"Namespace":  "VDM",
			"Metric":     "SEND",
			"Dimensions": map[string]string{"CONFIGURATION_SET": s},
			"StartDate":  from.Unix(),
			"EndDate":    until.Unix(),
		})
	}
	return queries
}

// parseSendResults maps a BatchGetMetricData response back to the sets of one chunk.
//
// Only data points stamped inside [from, until) count: if SES ever returns a bucket for the day
// before, adding it would write yesterday's sends into today's counter. A result without
// timestamps (or with a count that does not match the values) is summed whole, since there is
// nothing to filter by. A set that gets neither a result nor an error is reported as failed: an
// absent answer read as zero is the "not yet" that looks like "nothing" (law 2.9).
func parseSendResults(body []byte, sets []string, from, until time.Time) (map[string]int64, map[string]error) {
	sent := make(map[string]int64, len(sets))
	failed := make(map[string]error)
	var r struct {
		Results []struct {
			ID         string    `json:"Id"`
			Timestamps []float64 `json:"Timestamps"`
			Values     []int64   `json:"Values"`
		} `json:"Results"`
		Errors []struct {
			ID      string `json:"Id"`
			Code    string `json:"Code"`
			Message string `json:"Message"`
		} `json:"Errors"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		err = fmt.Errorf("decode send metrics: %w", err)
		for _, s := range sets {
			failed[s] = err
		}
		return sent, failed
	}
	byID := func(id string) (string, bool) {
		if len(id) < 2 || id[0] != 'q' {
			return "", false
		}
		i, err := strconv.Atoi(id[1:])
		if err != nil || i < 0 || i >= len(sets) {
			return "", false
		}
		return sets[i], true
	}
	for _, e := range r.Errors {
		if s, ok := byID(e.ID); ok {
			failed[s] = fmt.Errorf("ses send metrics for %q: %s %s", s, e.Code, e.Message)
		}
	}
	for _, res := range r.Results {
		s, ok := byID(res.ID)
		if !ok || failed[s] != nil {
			continue
		}
		sent[s] = sumInWindow(res.Timestamps, res.Values, from, until)
	}
	for _, s := range sets {
		if _, ok := sent[s]; !ok && failed[s] == nil {
			failed[s] = fmt.Errorf("ses send metrics for %q: no result returned", s)
		}
	}
	return sent, failed
}

// sumInWindow adds the values whose timestamp falls in [from, until).
func sumInWindow(stamps []float64, values []int64, from, until time.Time) int64 {
	var total int64
	if len(stamps) != len(values) {
		for _, v := range values {
			total += v
		}
		return total
	}
	for i, v := range values {
		at := time.Unix(int64(stamps[i]), 0)
		if !at.Before(from) && at.Before(until) {
			total += v
		}
	}
	return total
}

// ConfigurationSetExists reports whether the configuration set exists (GetConfigurationSet).
//
// It exists to tell "this set sent nothing today" from "there is no such set": VDM answers both
// with no data, and only the second one means the domain's mail is not being measured at all.
func (c *Client) ConfigurationSetExists(ctx context.Context, name string) (bool, error) {
	status, out, err := c.do(ctx, http.MethodGet, "/v2/email/configuration-sets/"+url.PathEscape(name), nil)
	if err != nil {
		return false, err
	}
	switch status {
	case http.StatusOK:
		return true, nil
	case http.StatusNotFound:
		return false, nil
	}
	return false, fmt.Errorf("ses get configuration set %q: HTTP %d: %s", name, status, out)
}
