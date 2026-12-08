package main

import (
	"context"
	"github.com/beskosorg/beskos/backend/internal/provisioning"
	"github.com/beskosorg/beskos/backend/internal/ses"
	"log"
	"os"
	"time"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/storage"
)

// startEditionWorkers registers the private edition's background jobs.
func startEditionWorkers(ctx context.Context, q *db.Queries, st *storage.Service) {
	startMetering(ctx, q, st)
}

func configureEditionProvisioning(q *db.Queries, machine *provisioning.Machine, sendSyncInterval time.Duration) {
	relay := ses.NewFromEnv()
	// Daily send counter follows SES, so the server's own mail counts toward the limit. Says once
	// that it is off when SES is not configured.
	startSendSync(q, relay, sendSyncInterval)
	if relay != nil {
		brand := os.Getenv("MAIL_BRAND_DOMAIN")
		if brand == "" {
			brand = os.Getenv("STALWART_DEFAULT_DOMAIN")
		}
		machine.WithRelay(relay, brand)
		log.Printf("SES relay enabled (white-label BYODKIM; brand=%s)", brand)
		// Reputation sentinel: suspends one customer before AWS suspends everyone.
		startReputation(q, relay)
	}
}
