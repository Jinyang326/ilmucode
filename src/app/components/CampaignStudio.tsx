"use client";

import { useState } from "react";
import { useLang } from "@/lib/i18n";

const control = "w-full rounded-lg border border-neutral-300 bg-white px-2 py-2 text-sm";
const button = "rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50";
const panel = "mt-4 space-y-3 rounded-xl border border-neutral-200 bg-white p-4";

export default function CampaignStudio({ id, shootDate, deadline, terms }: {
  id: string;
  shootDate?: string | null;
  deadline?: string | null;
  terms: { id: string; description: string; status: string }[];
}) {
  const { t, lang } = useLang();
  const [format, setFormat] = useState("ideas");
  const [tone, setTone] = useState("natural");
  const [language, setLanguage] = useState(lang === "zh" ? "Chinese" : "English");
  const [notes, setNotes] = useState("");
  const [content, setContent] = useState("");
  const [generation, setGeneration] = useState("");
  const [generating, setGenerating] = useState(false);
  const [shoot, setShoot] = useState(shootDate ?? "");
  const [due, setDue] = useState(deadline ?? "");
  const [saving, setSaving] = useState(false);
  const [scheduleStatus, setScheduleStatus] = useState("");
  const endpoint = "/api/deals/" + id + "/studio";

  async function generate() {
    setGenerating(true);
    setGeneration("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format, tone, language, notes }),
      });
      const result = await response.json();
      if (response.ok) setContent(result.content);
      else if (result.error === "missingBrief") setGeneration("Add the brand brief below or import the campaign chat first.");
      else if (result.error === "billing") setGeneration("The AI quota is unavailable.");
      else setGeneration("Could not generate content. Try again.");
    } catch {
      setGeneration("Could not generate content. Try again.");
    } finally {
      setGenerating(false);
    }
  }

  async function saveSchedule() {
    setSaving(true);
    setScheduleStatus("");
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shoot_date: shoot || null, submission_deadline: due || null }),
      });
      setScheduleStatus(response.ok ? "Dates saved." : "Could not save dates.");
    } catch {
      setScheduleStatus("Could not save dates.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className={panel}>
        <h2 className="font-semibold">{t("AI content assistant")}</h2>
        <div className="grid grid-cols-3 gap-2 text-xs">
          <label>{t("Format")}
            <select className={control} value={format} onChange={(event) => setFormat(event.target.value)}>
              <option value="ideas">{t("Post ideas")}</option>
              <option value="script">{t("Video script")}</option>
              <option value="caption">{t("Caption")}</option>
            </select>
          </label>
          <label>{t("Tone")}
            <select className={control} value={tone} onChange={(event) => setTone(event.target.value)}>
              <option value="natural">{t("Natural")}</option>
              <option value="malaysian">{t("Malaysian style")}</option>
              <option value="playful">{t("Playful")}</option>
              <option value="professional">{t("Professional")}</option>
            </select>
          </label>
          <label>{t("Draft language")}
            <select className={control} value={language} onChange={(event) => setLanguage(event.target.value)}>
              <option value="Chinese">中文</option>
              <option value="English">English</option>
              <option value="Bahasa Melayu">Bahasa Melayu</option>
            </select>
          </label>
        </div>
        <label className="block text-xs">{t("Extra brief or chosen idea")}
          <textarea className={control} rows={3} maxLength={1500} value={notes}
            onChange={(event) => setNotes(event.target.value)} />
        </label>
        <button type="button" className={button} disabled={generating} onClick={generate}>
          {t(generating ? "Generating…" : "Generate")}
        </button>
        {generation && <p role="status" className="text-sm">{t(generation)}</p>}
        {content && <label className="block text-xs">{t("Editable draft")}
          <textarea className={control} rows={12} value={content} onChange={(event) => setContent(event.target.value)} />
        </label>}
      </section>
      <section className={panel}>
        <h2 className="font-semibold">{t("Campaign calendar")}</h2>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <label>{t("Filming date")}
            <input type="date" className={control} value={shoot} disabled={saving}
              onChange={(event) => { setShoot(event.target.value); setScheduleStatus(""); }} />
          </label>
          <label>{t("Submission deadline")}
            <input type="date" className={control} value={due} disabled={saving}
              onChange={(event) => { setDue(event.target.value); setScheduleStatus(""); }} />
          </label>
        </div>
        {shoot && due && shoot > due && <p className="text-sm text-amber-800">{t("Filming is scheduled after the deadline.")}</p>}
        <button type="button" className={button} disabled={saving} onClick={saveSchedule}>
          {t(saving ? "Saving…" : "Save dates")}
        </button>
        {scheduleStatus && <p role="status" className="text-sm">{t(scheduleStatus)}</p>}
        <div className="border-t border-neutral-200 pt-3 text-sm">
          <h3 className="font-medium">{t("Deadline from the brand chat")}</h3>
          {terms.length ? <ul className="mt-1 space-y-1">
            {terms.map((term) => <li key={term.id}>{term.description} · {t(term.status === "agreed" ? "Agreed" : "Pending")}</li>)}
          </ul> : <p className="text-neutral-600">{t("No deadline found in the chat.")}</p>}
        </div>
      </section>
    </>
  );
}
