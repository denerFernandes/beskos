import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { WebmailSession } from "./auth";
import { ApiError, backend } from "./backend";
import { AnnouncementsBoard } from "./AnnouncementsBoard";
import { displayName, initials, hueFor } from "./util";
import { briefingDayPrefix, briefingKey, pruneBriefings } from "./briefingCache";
import { renderRich } from "./richtext";
import { MAX_TASK_BOARDS, agendaItems, briefingMarkdown, dueTone, fmtDue, myPendingTasks } from "./todayData";
import type { CalEvent } from "./calendarApi";
import { IcCalendar, IcColumns, IcMail } from "../panel/icons";
import "./today.css";

// Time of day: shapes the briefing (morning looks ahead, afternoon picks back up, night wraps up + previews tomorrow).
function dayPeriod(h: number): "morning" | "afternoon" | "night" {
  return h < 12 ? "morning" : h < 18 ? "afternoon" : "night";
}

// "Today" screen: AI-generated daily briefing (cached per day+period) + the organization's announcements board.
export function TodayView({ session }: { session: WebmailSession }) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const svc = session.service;
  const lang = i18n.language;

  const today = new Date();
  const dayStart = new Date(today); dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(today); dayEnd.setHours(23, 59, 59, 0);
  const period = dayPeriod(today.getHours());
  const dateStr = today.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" });
  // Language in the key: if the user switches the UI language, the summary is regenerated in that
  // language instead of serving the old cache (the AI always answers in the page's language).
  const cacheKey = briefingKey(session.email, today, period, lang);
  useEffect(() => { pruneBriefings(briefingDayPrefix(session.email, new Date())); }, [session.email]);
  const meQ = useQuery({ queryKey: ["me-presence"], queryFn: () => backend.me(), retry: false });
  const meId = meQ.data?.id;
  const greetName = meQ.data?.name?.trim() || session.email.split("@")[0];

  const boxesQ = useQuery({ queryKey: ["mailboxes"], queryFn: () => svc.mailboxes(), retry: false });
  const inboxId = boxesQ.data?.find((b) => b.role === "inbox")?.id;
  const emailsQ = useQuery({ queryKey: ["today-emails", inboxId], queryFn: () => svc.listEmails(inboxId!, 0, 5), enabled: !!inboxId, retry: false });
  const eventsQ = useQuery({ queryKey: ["today-events"], queryFn: () => backend.events(dayStart.toISOString(), dayEnd.toISOString()), retry: false });
  const tasksQ = useQuery({
    queryKey: ["today-tasks", meId],
    queryFn: async () => {
      const bs = (await backend.boards()).slice(0, MAX_TASK_BOARDS);
      return myPendingTasks(await Promise.all(bs.map((b) => backend.board(b.id))), meId!);
    },
    enabled: !!meId, retry: false,
  });
  // At night, also tomorrow's agenda (so the briefing can preview the next day).
  const tomStart = new Date(dayStart); tomStart.setDate(tomStart.getDate() + 1);
  const tomEnd = new Date(dayEnd); tomEnd.setDate(tomEnd.getDate() + 1);
  const tomorrowQ = useQuery({ queryKey: ["tomorrow-events"], queryFn: () => backend.events(tomStart.toISOString(), tomEnd.toISOString()), enabled: period === "night", retry: false });

  const when = (e: CalEvent) => (e.all_day ? t("webmail.today.allDay") : fmtTime(e.starts_at, lang));
  const agenda = agendaItems(eventsQ.data ?? []);
  const myTasks = tasksQ.data ?? [];
  const mails = emailsQ.data?.items ?? [];
  const events = agenda.map((e) => `${when(e)} ${e.title}`);
  const tasks = myTasks.map(({ card: c }) => c.title + (c.due ? ` (${fmtDue(c.due, lang)})` : ""));
  const emails = mails.map((m) => `${displayName(m.from)} — ${m.subject}`);
  const tomorrow = agendaItems(tomorrowQ.data ?? []).map((e) => `${when(e)} ${e.title}`);
  const mailErr = boxesQ.isError || emailsQ.isError || (boxesQ.isSuccess && !inboxId);
  const tasksErr = meQ.isError || tasksQ.isError;
  const sourceErr = mailErr || eventsQ.isError || tasksErr || tomorrowQ.isError;
  const ready = !sourceErr && emailsQ.isSuccess && eventsQ.isSuccess && tasksQ.isSuccess && (period !== "night" || tomorrowQ.isSuccess);

  // Briefing cached per day+period in localStorage: generates once per morning/afternoon/night and reuses it.
  const [brief, setBrief] = useState<string>(() => { try { return localStorage.getItem(cacheKey) ?? ""; } catch { return ""; } });
  const [genLoading, setGenLoading] = useState(false);
  const [genErr, setGenErr] = useState("");
  const generate = async (force = false) => {
    if (!ready || (!force && brief) || genLoading) return;
    setGenLoading(true);
    setGenErr("");
    try {
      const r = await backend.briefing({ date: dateStr, events, tasks, emails, period, tomorrow: period === "night" ? tomorrow : undefined });
      setBrief(r.briefing);
      try { localStorage.setItem(cacheKey, r.briefing); } catch { /* quota */ }
    } catch (e) {
      // AI switched off for the organization: the plain notice. Any other failure says what happened.
      setGenErr(e instanceof ApiError && e.code === "ai.disabled" ? t("webmail.today.noAI")
        : e instanceof ApiError && e.message ? e.message : t("webmail.today.aiError"));
    } finally { setGenLoading(false); }
  };
  // Generates automatically only if there is no cache yet for this day+period.
  useEffect(() => { if (ready && !brief) void generate(); /* eslint-disable-next-line */ }, [ready]);

  const briefBody = genLoading ? <p>{t("webmail.ai.generating")}</p>
    : brief ? <div className="brief-md">{renderRich(briefingMarkdown(brief))}</div>
    : genErr ? <p className="today-err">{genErr}</p>
    : sourceErr ? <p className="today-err">{t("webmail.today.sourcesError")}</p>
    : <p>{t("webmail.today.loading")}</p>;

  return (
    <div className="tday"><div className="tday-in">
      <div className="tday-head">
        <div>
          <h1>{t("webmail.today.greeting", { name: greetName })}</h1>
          <p className="date">{dateStr.charAt(0).toLocaleUpperCase(lang) + dateStr.slice(1)}</p>
        </div>
        <button className="regen" disabled={!ready || genLoading} onClick={() => generate(true)}>✦ {t("webmail.today.regenerate")}</button>
      </div>

      <div className="brief">
        <h4>✦ {t("webmail.today.summary")}</h4>
        {briefBody}
      </div>

      <div className="tgrid">
        <div className="tcard">
          <h3><IcCalendar size={15} /> {t("webmail.today.agenda")} <span className="n">{agenda.length}</span></h3>
          {eventsQ.isError ? <Note err text={t("webmail.today.loadError")} />
            : eventsQ.isPending ? <Note text={t("webmail.today.loading")} />
            : agenda.length === 0 ? <Note text={t("webmail.today.noEvents")} />
            : agenda.map((e) => (
              <div className="titem" key={e.id + e.starts_at} onClick={() => nav(`/mail/cal/${e.id}?d=${encodeURIComponent(e.starts_at)}`)}>
                <span className="tt3">{when(e)}</span>
                <span className="tdot" style={{ background: e.color }} />
                <div><div className="th">{e.title}</div>{e.location && <div className="tx">{e.location}</div>}</div>
              </div>
            ))}
        </div>

        <div className="tcard">
          <h3><IcColumns size={15} /> {t("webmail.today.tasks")} <span className="n">{myTasks.length}</span></h3>
          {tasksErr ? <Note err text={t("webmail.today.loadError")} />
            : !tasksQ.isSuccess ? <Note text={t("webmail.today.loading")} />
            : myTasks.length === 0 ? <Note text={t("webmail.today.noTasks")} />
            : myTasks.map(({ card: c, boardId }) => (
              <div className="titem" key={c.id} onClick={() => nav(`/mail/kanban/${boardId}/${c.id}`)}>
                <span className="tdot" style={{ background: "var(--rose)" }} />
                <div style={{ flex: 1 }}><div className="th">{c.title}</div>{c.card_key && <div className="tx">{c.card_key}</div>}</div>
                {c.due && <span className={"due " + dueTone(c.due, today)}>{fmtDue(c.due, lang)}</span>}
              </div>
            ))}
        </div>

        <div className="tcard">
          <h3><IcMail size={15} /> {t("webmail.today.emails")} <span className="n">{mails.length}</span></h3>
          {mailErr ? <Note err text={t("webmail.today.loadError")} />
            : !emailsQ.isSuccess ? <Note text={t("webmail.today.loading")} />
            : mails.length === 0 ? <Note text={t("webmail.today.noEmails")} />
            : mails.map((m) => {
              const name = displayName(m.from);
              return (
                <div className="titem" key={m.id} onClick={() => nav(`/mail/mail/inbox/${m.id}`)}>
                  <div className="av" style={{ width: 34, height: 34, background: hueFor(m.from?.[0]?.email ?? name) }}>{initials(name)}</div>
                  <div style={{ flex: 1 }}><div className="th">{name}</div><div className="tx">{m.subject}</div></div>
                </div>
              );
            })}
        </div>
      </div>

      <AnnouncementsBoard />
    </div></div>
  );
}

// One non-clickable line inside a card: loading, empty, or (err) a load failure.
function Note({ text, err }: { text: string; err?: boolean }) {
  return <div className="titem" style={{ cursor: "default" }}><span className={"tx" + (err ? " today-err" : "")}>{text}</span></div>;
}

function fmtTime(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}
