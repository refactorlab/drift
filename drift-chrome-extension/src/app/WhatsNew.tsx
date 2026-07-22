import { useEffect } from 'react';
import { notesSince } from '../core/changelog';
import { dismissWhatsNew } from '../state/updateStatus';

// Full-screen "What's new" view (same shell as Context/Settings). Lists every
// release the user gained by updating — notesSince() collapses to just the current
// release when the previous version is unknown, so the panel is never empty and
// never dumps the entire history.
//
// Opening the panel IS the acknowledgement: we clear the pending flag on mount so
// the banner doesn't nag on the next open. `previousVersion` is snapshotted by the
// caller before that happens.
export function WhatsNew({
  previousVersion,
  onBack,
}: {
  previousVersion: string | undefined;
  onBack: () => void;
}) {
  useEffect(() => {
    void dismissWhatsNew();
  }, []);

  const notes = notesSince(previousVersion);

  return (
    <div className="drift-app drift-root">
      <header className="app-bar">
        <button className="iconbtn" title="Back" onClick={onBack}>
          ←
        </button>
        <h1>What’s new</h1>
      </header>

      {notes.length === 0 ? (
        <div className="drift-empty">
          <div className="big">✨</div>
          You’re on the latest version.
        </div>
      ) : (
        <div className="whatsnew-list">
          {notes.map((n) => (
            <section className="whatsnew-release" key={n.version}>
              <div className="whatsnew-head">
                <span className="whatsnew-version">v{n.version}</span>
                {n.date && <span className="whatsnew-date">{n.date}</span>}
              </div>
              <h2 className="whatsnew-title">{n.title}</h2>
              <ul className="whatsnew-highlights">
                {n.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </section>
          ))}
          <button className="btn block" onClick={onBack}>
            Got it
          </button>
        </div>
      )}
    </div>
  );
}
