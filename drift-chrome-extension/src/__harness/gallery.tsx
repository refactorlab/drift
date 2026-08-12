// The THEME GALLERY, in a real browser.
//
// Why it needs one: twenty-five tiles are twenty-five gradients, twenty-five composited
// cards and twenty-five `color-mix()` borders, and jsdom computes none of that — a test
// there can only assert that the right custom properties were SET. The questions worth
// asking are "does any tile come out looking like another", "is the selected ring
// visible on a dark tile as well as a light one" and "does the grid still work at panel
// width", and all three are questions about pixels.

// Both, and in the app's own order: `theme.css` holds the --drift-* tokens that
// app.css consumes (App.tsx imports it the same way). Without it the selection ring's
// colour is undefined, the whole box-shadow is invalid, and the ring silently does not
// paint — which is exactly what the first screenshot of this page showed.
import '../ui/theme.css';
import '../app/app.css';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ThemeGallery } from '../app/course/ThemeGallery';
import { applyQuizPreset } from '../core/quizThemes';
import { DEFAULT_THEME, type CourseTheme } from '../core/quizCourse';

function Harness() {
  const [theme, setTheme] = useState<CourseTheme>(DEFAULT_THEME);
  (window as unknown as Record<string, unknown>).__theme = () => theme;
  return <ThemeGallery theme={theme} onPick={(id) => setTheme((t) => applyQuizPreset(t, id))} />;
}

createRoot(document.getElementById('panel')!).render(<Harness />);
(window as unknown as Record<string, unknown>).__galleryReady = true;
