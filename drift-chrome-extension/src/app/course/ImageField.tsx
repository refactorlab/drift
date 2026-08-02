// One image input, used for all three images a course can hold: the logo, the page
// background, and a picture in a question.
//
// ONE COMPONENT AND NOT THREE, because the three differ only in what "good" means —
// which is data (`ImageRole`), not behaviour. Everything else is identical and is the
// part that is fiddly to get right: three ways in (drop, paste, browse) that must not
// drift, a verdict the author can act on, a preview, and a clear.
//
// PASTE IS A FIRST-CLASS ENTRY POINT, not a nicety. The shortest path from "our brand
// mark is in this Figma frame" to "it is in the course" is ⌘C ⌘V; making somebody
// export a PNG first is a step that exists only because a tool did not handle a paste.
// It is wired on the drop zone itself (which is focusable for exactly this reason)
// rather than on the document, so it cannot swallow a paste meant for a text field.

import { useId, useRef, useState } from 'react';
import { formatBytes, imageFromClipboard, readImageFile, type ImageRole, type ImageVerdict } from '../../core/quizImages';
import { CheckCircleIcon, ImageIcon, TrashIcon, UploadIcon, WarningIcon } from '../../ui/icons';

export interface ImageFieldProps {
  label: string;
  /** Decides what counts as sharp enough and heavy — see quizImages. */
  role: ImageRole;
  value: string | null;
  onChange: (dataUri: string | null) => void;
  /** One line under the control explaining what this image is for. */
  hint?: string;
  /** Rendered behind the preview, so a transparent logo is judged against the surface
   *  it will actually sit on rather than against the studio's dark panel. */
  previewBackground?: string;
}

export function ImageField({ label, role, value, onChange, hint, previewBackground }: ImageFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [verdict, setVerdict] = useState<ImageVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const describedBy = useId();

  /** The ONE funnel. Drop, paste and browse all land here, so a rule added for one is
   *  a rule for all three — the class of bug where "it validates on browse but not on
   *  drop" cannot exist. */
  async function accept(file: Blob | null): Promise<void> {
    if (!file) return;
    setBusy(true);
    setError(null);
    const result = await readImageFile(file, role);
    setBusy(false);
    if ('error' in result) {
      setError(result.error);
      setVerdict(null);
      return;
    }
    setVerdict(result.verdict);
    onChange(result.dataUri);
  }

  return (
    <div className="cq-imagefield">
      <span className="cq-imagefield-label">{label}</span>

      <div
        className={`cq-imagedrop ${dragOver ? 'over' : ''} ${value ? 'filled' : ''}`}
        // Focusable and given a button role so the keyboard path is real: Enter or
        // Space opens the picker, and ⌘V works because focus is here.
        role="button"
        tabIndex={0}
        aria-label={`${label} — drop, paste or browse for an image`}
        aria-describedby={describedBy}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void accept(imageFromClipboard(e.dataTransfer));
        }}
        onPaste={(e) => {
          const file = imageFromClipboard(e.clipboardData);
          if (!file) return;
          e.preventDefault();
          void accept(file);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/svg+xml,image/webp,image/gif"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            e.target.value = '';
            void accept(file);
          }}
        />

        {value ? (
          <img className="cq-imagepreview" src={value} alt="" style={previewBackground ? { background: previewBackground } : undefined} />
        ) : (
          <span className="cq-imagedrop-icon">
            <ImageIcon size={20} />
          </span>
        )}

        <span className="cq-imagedrop-text">
          {busy ? 'Reading…' : value ? 'Click, drop or paste to replace' : 'Drop, paste or click to choose'}
        </span>
      </div>

      <div className="cq-imagefield-foot">
        {value && (
          <button
            className="iconbtn"
            title={`Remove ${label.toLowerCase()}`}
            aria-label={`Remove ${label.toLowerCase()}`}
            onClick={() => {
              onChange(null);
              setVerdict(null);
              setError(null);
            }}
          >
            <TrashIcon size={13} />
          </button>
        )}
        <button className="btn ghost" onClick={() => inputRef.current?.click()}>
          <UploadIcon size={13} /> Choose
        </button>
      </div>

      {/* The verdict is a REPORT, not a gate: an image that is soft or heavy still goes
          in, with the cost named. The only refusals are unreadable and enormous. */}
      {error ? (
        <p className="pv-note cq-note-warn" role="alert">
          <WarningIcon size={13} /> {error}
        </p>
      ) : verdict ? (
        <p className={`pv-note ${verdict.level === 'good' ? '' : 'cq-note-warn'}`}>
          {verdict.level === 'good' ? <CheckCircleIcon size={13} /> : <WarningIcon size={13} />} {verdict.message}
        </p>
      ) : value ? (
        <p className="pv-note">In place · {formatBytes(Math.round(((value.length - value.indexOf(',') - 1) * 3) / 4))}</p>
      ) : null}

      {hint && (
        <p className="pv-note" id={describedBy}>
          {hint}
        </p>
      )}
    </div>
  );
}
