import { useState } from "react";
import type { DetectionEvent, ReviewStatus } from "../lib/domain";
import { reviewLabels } from "../lib/domain";
import Icon from "./Icon";

export default function EventReview({
  event,
  demo,
  onSave,
}: {
  event: DetectionEvent;
  demo: boolean;
  onSave: (verdict: ReviewStatus, note: string) => Promise<void>;
}) {
  const [verdict, setVerdict] = useState<ReviewStatus>(
    event.review_status || "pending",
  );
  const [note, setNote] = useState(event.review_note || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const changed =
    verdict !== (event.review_status || "pending") ||
    note !== (event.review_note || "");
  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      await onSave(verdict, note);
      setSaved(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "The review could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="review-editor" aria-label="Review this capture">
      <div className="review-editor-heading">
        <span className="eyebrow">YOUR OBSERVATION</span>
        <h3>What’s in this capture?</h3>
        <p>Keep your observation separate from the model’s prediction.</p>
      </div>
      <fieldset className="review-choices">
        <legend className="sr-only">Review verdict</legend>
        {(["confirmed_bear", "not_bear", "pending"] as const).map((value) => (
          <label
            key={value}
            className={
              verdict === value ? "review-choice selected" : "review-choice"
            }
          >
            <input
              type="radio"
              name={`verdict-${event.id}`}
              value={value}
              checked={verdict === value}
              onChange={() => {
                setVerdict(value);
                setSaved(false);
              }}
            />
            <Icon
              name={
                value === "confirmed_bear"
                  ? "bear"
                  : value === "not_bear"
                    ? "close"
                    : "clock"
              }
              size={19}
            />
            <span>
              {reviewLabels[value]}
              <small>
                {value === "confirmed_bear"
                  ? "A bear is visible in the image"
                  : value === "not_bear"
                    ? "Another animal, person, or false alert"
                    : "Not enough evidence to decide"}
              </small>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="review-note-label" htmlFor="review-note">
        Review notes <span>optional</span>
      </label>
      <textarea
        id="review-note"
        value={note}
        maxLength={2000}
        placeholder="Lighting, distance, mistaken identity, or anything worth investigating…"
        onChange={(e) => {
          setNote(e.target.value);
          setSaved(false);
        }}
      />
      <div className="review-save-line">
        <span>{note.length}/2,000</span>
        <button
          className="primary-button"
          disabled={saving || !changed}
          onClick={() => void save()}
        >
          <Icon name="check" size={16} />
          {saving ? "Saving…" : "Save review"}
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="review-saved" role="status">
          <Icon name="check" size={16} />
          {demo
            ? "Sample review saved for this preview session."
            : "Review saved to this event."}
        </p>
      )}
      <p className="review-disclaimer">
        {demo
          ? "Sample reviews do not enter the real event database."
          : "This is a human observation, not a model accuracy benchmark."}
      </p>
    </section>
  );
}
