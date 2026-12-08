import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { PasswordField } from "./PasswordField";
import { IcUsers, IcPlus } from "../panel/icons";
import { loginOk, normalizeLogin } from "./teamLogic";

type Domain = { id: string; domain: string };

// Last step of the first-access wizard: create the team's accounts through POST /api/users, the
// same route as the admin console. The owner types the temporary password; each person chooses
// their own at first sign-in. `domain` is the first ACTIVE domain, or undefined when there is none.
export function OnboardingTeam({ domain, loading, finishing, onFinish }: {
  domain: Domain | undefined;
  loading: boolean;
  finishing: boolean;
  onFinish: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [login, setLogin] = useState("");
  const [pwd, setPwd] = useState("");
  const [err, setErr] = useState("");
  const [created, setCreated] = useState<string[]>([]);
  const pwOk = useRef(false);
  const clean = normalizeLogin(login);

  const create = useMutation({
    mutationFn: () => api.createUser(domain!.id, clean, name.trim(), pwd, "member"),
    onSuccess: (u) => {
      setCreated((v) => [...v, u.email]);
      setName(""); setLogin(""); setPwd(""); setErr("");
      qc.invalidateQueries({ queryKey: ["members"] });
      qc.invalidateQueries({ queryKey: ["admin-mailboxes"] });
    },
    onError: (e) => setErr((e as Error).message),
  });

  return (
    <>
      <h1>{t("onboarding.h2")}</h1>
      {loading && <p className="ob-sub">…</p>}
      {!loading && !domain && (
        <>
          <p className="ob-sub">{t("onboarding.teamNeedDomain")}</p>
          <button className="ob-cta" disabled={finishing} onClick={onFinish}>{t("onboarding.enter")}</button>
        </>
      )}
      {domain && (
        <>
          <p className="ob-sub">{t("onboarding.p2", { domain: domain.domain })}</p>
          <label className="ob-fld"><span>{t("usersSection.name")}</span>
            <input value={name} autoFocus onChange={(e) => { setErr(""); setName(e.target.value); }} />
          </label>
          <label className="ob-fld"><span>{t("usersSection.login")}</span>
            <span className="ob-login">
              <input value={login} onChange={(e) => { setErr(""); setLogin(e.target.value); }} />
              <span className="ob-at">@{domain.domain}</span>
            </span>
          </label>
          <PasswordField label={t("login.password")} value={pwd} userInputs={[clean, domain.domain]}
            onChange={(v) => { setErr(""); setPwd(v); }} onStrength={(s) => { pwOk.current = s.ok; }} />
          <p className="ob-sub">{t("usersSection.firstSignInNote")}</p>
          {err && <p className="ob-err">{err}</p>}
          <button className="ob-add" disabled={create.isPending || !loginOk(clean) || !pwOk.current}
            onClick={() => create.mutate()}><IcPlus size={16} />{t("onboarding.teamAdd")}</button>
          {created.length > 0 && (
            <>
              <p className="ob-sub">{t("onboarding.teamCreated")}</p>
              <ul className="ob-list">
                {created.map((e) => <li key={e}><IcUsers size={14} /> {e}</li>)}
              </ul>
            </>
          )}
          <button className="ob-cta" disabled={finishing || create.isPending} onClick={onFinish}>{t("onboarding.enter")}</button>
          {created.length === 0 && <button className="ob-skip" onClick={onFinish}>{t("onboarding.skip")}</button>}
        </>
      )}
    </>
  );
}
