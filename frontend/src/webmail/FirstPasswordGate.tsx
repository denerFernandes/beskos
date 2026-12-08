import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { backend } from "./backend";
import { BESKOS_MARK } from "./branding";
import { PasswordField } from "./PasswordField";
import "./onboarding.css";

// Forced password change on first access. An administrator created the account, or reset this
// person's password, so the current password is one the administrator knows. Until the person sets
// their own, the server refuses everything else (auth.password_change_required); this screen is the
// only thing rendered, and the app behind it does not mount, so none of its requests are sent.
// Same card as the owner's first-access wizard (onboarding.css).
export function FirstPasswordGate({ email, onLogout, children }: { email: string; onLogout: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, retry: false, refetchOnWindowFocus: true });
  const [cur, setCur] = useState(""), [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [err, setErr] = useState("");
  const [strong, setStrong] = useState(false);
  const save = useMutation({
    mutationFn: () => backend.firstPassword(cur, pw),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["me"] });
      void qc.invalidateQueries({ queryKey: ["me-presence"] });
    },
    onError: (e) => setErr((e as Error).message),
  });

  // Until /api/me answers, nothing is known about the flag: mounting the app would fire its requests
  // and, for a flagged person, fill the screen with refusals. An error falls through to the app,
  // whose own session check handles it.
  if (me.isPending) return <div className="wm" />;
  if (me.data?.must_change_password !== true) return <>{children}</>;

  return (
    <div className="wm">
      <div className="ob">
        <div className="ob-card">
          <header className="ob-head"><img src={BESKOS_MARK} alt="" /></header>
          <h1>{t("firstPassword.title")}</h1>
          <p className="ob-sub">{t("firstPassword.desc", { email })}</p>
          <label className="ob-fld"><span>{t("firstPassword.current")}</span>
            <input type="password" autoComplete="current-password" value={cur} autoFocus onChange={(e) => { setErr(""); setCur(e.target.value); }} />
          </label>
          <PasswordField label={t("onboarding.password")} value={pw} userInputs={[email]}
            onChange={(v) => { setErr(""); setPw(v); }} onStrength={(s) => setStrong(s.ok)} />
          <label className="ob-fld"><span>{t("onboarding.password2")}</span>
            <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => { setErr(""); setPw2(e.target.value); }} />
          </label>
          {err && <p className="ob-err">{err}</p>}
          <button className="ob-cta" disabled={save.isPending || !cur || !strong || pw !== pw2}
            onClick={() => {
              if (!strong) { setErr(t("webmail.pwHintWeak")); return; }
              if (pw !== pw2) { setErr(t("onboarding.errPwMatch")); return; }
              save.mutate();
            }}>{t("onboarding.continue")}</button>
          <button className="ob-skip" onClick={onLogout}>{t("webmail.logout")}</button>
        </div>
      </div>
    </div>
  );
}
