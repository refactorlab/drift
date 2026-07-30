// Finding an icon by what you MEAN, entirely offline.
//
// THE BUG THIS REPLACES. Icons used to be chosen by writing a keyword and hoping
// the remote search found artwork for it. It usually didn't, because Iconify's
// search matches icon NAMES within a set, not concepts:
//     /search?query=security&prefix=lucide   → { icons: [], total: 0 }
//     /search?query=encryption&prefix=lucide → { icons: [], total: 0 }
// lucide simply has no icon called "security" — it has `shield` and `lock`. Every
// such keyword fell through the resolver to a generic circle, silently, and the
// only way to find out was to rebuild the whole deck. That is why picking an icon
// felt like a coin flip.
//
// THE FIX IS AN INDEX, NOT A REQUEST. The full name list ships in the bundle
// (iconCatalog.generated.ts), so search is a synchronous array scan: instant, the
// same answer every time, and correct with the network off. What the name list
// can't do — map a WORD PEOPLE WRITE onto the icon that depicts it — is what
// {@link ICON_CONCEPTS} is for. It is small, hand-kept, and every target is
// asserted to exist in the catalogue by iconSearch.test.ts, so a synonym can
// never rot into a dead end.
//
// Pure and DOM-free: the picker, the resolver and the tests all read it.

import { LUCIDE_ICON_NAMES, LUCIDE_ALIASES } from './iconCatalog.generated';

/**
 * Concept → the icons that depict it, best first.
 *
 * Keys are what a person (or the slide-writing model) actually types — the
 * vocabulary of a business or engineering deck — NOT icon names. A key that
 * happens to also be an icon name is redundant; the name index already covers it.
 *
 * Keep this curated. It is not trying to be a thesaurus: it exists so the twenty
 * concepts every deck reaches for land on real artwork on the first try.
 */
export const ICON_CONCEPTS: Readonly<Record<string, readonly string[]>> = {
  // ── Security, risk, trust ────────────────────────────────────────────────
  security: ['shield', 'shield-check', 'lock'],
  secure: ['shield-check', 'lock'],
  encryption: ['lock', 'key-round', 'shield'],
  privacy: ['eye-off', 'lock', 'shield'],
  authentication: ['key-round', 'fingerprint', 'user-check'],
  auth: ['key-round', 'fingerprint'],
  password: ['lock', 'key-round', 'asterisk'],
  permission: ['key-round', 'user-check', 'lock'],
  access: ['key-round', 'door-open', 'user-check'],
  identity: ['fingerprint', 'user-round', 'contact'],
  vulnerability: ['shield-off', 'unlock', 'bug'],
  threat: ['shield-alert', 'triangle-alert'],
  fraud: ['shield-alert', 'user-x'],
  firewall: ['brick-wall', 'shield'],
  risk: ['triangle-alert', 'shield-alert'],
  warning: ['triangle-alert', 'octagon-alert'],
  safety: ['hard-hat', 'shield-check'],
  trust: ['handshake', 'shield-check'],
  compliance: ['clipboard-check', 'scale', 'shield-check'],
  audit: ['clipboard-check', 'search-check'],
  governance: ['scale', 'landmark'],
  legal: ['scale', 'gavel'],
  policy: ['scroll-text', 'scale'],

  // ── Money ────────────────────────────────────────────────────────────────
  revenue: ['dollar-sign', 'trending-up', 'banknote'],
  sales: ['dollar-sign', 'shopping-cart', 'trending-up'],
  money: ['banknote', 'dollar-sign', 'coins'],
  profit: ['trending-up', 'dollar-sign'],
  cost: ['wallet', 'calculator', 'banknote'],
  budget: ['wallet', 'calculator', 'piggy-bank'],
  savings: ['piggy-bank', 'coins'],
  price: ['tag', 'dollar-sign'],
  pricing: ['tag', 'dollar-sign', 'receipt'],
  discount: ['percent', 'tag'],
  promotion: ['percent', 'megaphone'],
  billing: ['receipt', 'credit-card'],
  invoice: ['receipt', 'file-text'],
  payment: ['credit-card', 'wallet'],
  checkout: ['shopping-cart', 'credit-card'],
  finance: ['landmark', 'banknote', 'chart-line'],
  bank: ['landmark', 'banknote'],
  tax: ['percent', 'receipt'],
  investment: ['trending-up', 'coins'],
  upsell: ['circle-arrow-up', 'trending-up'],
  upgrade: ['circle-arrow-up', 'sparkles'],
  value: ['gem', 'star'],
  premium: ['gem', 'crown', 'award'],

  // ── People ───────────────────────────────────────────────────────────────
  customer: ['user-round', 'users-round'],
  client: ['user-round', 'briefcase'],
  user: ['user-round', 'users'],
  people: ['users', 'users-round'],
  team: ['users', 'users-round'],
  audience: ['users', 'megaphone'],
  loyalty: ['heart-handshake', 'heart'],
  satisfaction: ['smile', 'star'],
  retention: ['repeat', 'heart-handshake'],
  churn: ['user-minus', 'trending-down'],
  onboarding: ['user-plus', 'door-open'],
  hiring: ['user-plus', 'briefcase'],
  recruiting: ['user-search', 'user-plus'],
  training: ['graduation-cap', 'book-open'],
  education: ['graduation-cap', 'book-open'],
  learning: ['book-open', 'graduation-cap', 'brain'],
  knowledge: ['brain', 'book-open', 'library'],
  coaching: ['graduation-cap', 'users'],
  collaboration: ['users', 'handshake', 'share-2'],
  partnership: ['handshake', 'heart-handshake'],
  partner: ['handshake'],
  support: ['life-buoy', 'headset'],
  service: ['concierge-bell', 'headset'],
  help: ['life-buoy', 'circle-help'],
  feedback: ['message-circle', 'star'],
  review: ['star', 'message-square-quote'],

  // ── Business ─────────────────────────────────────────────────────────────
  business: ['briefcase', 'building-2'],
  company: ['building-2', 'briefcase'],
  organisation: ['building-2', 'network'],
  organization: ['building-2', 'network'],
  enterprise: ['building', 'building-2'],
  office: ['building-2', 'briefcase'],
  store: ['store', 'shopping-bag'],
  retail: ['store', 'shopping-cart'],
  product: ['package', 'box'],
  inventory: ['boxes', 'warehouse'],
  stock: ['boxes', 'warehouse'],
  logistics: ['truck', 'package'],
  shipping: ['truck', 'package'],
  delivery: ['truck', 'package-check'],
  supply: ['truck', 'boxes'],
  market: ['store', 'chart-line'],
  marketing: ['megaphone', 'mail'],
  campaign: ['megaphone', 'target'],
  brand: ['palette', 'badge-check'],
  competition: ['swords', 'trophy'],
  competitor: ['swords', 'users'],
  strategy: ['chess-knight', 'map', 'compass'],
  roadmap: ['map', 'route', 'flag'],
  vision: ['eye', 'telescope'],
  mission: ['target', 'flag'],
  goal: ['target', 'flag'],
  objective: ['target', 'crosshair'],
  milestone: ['milestone', 'flag'],
  priority: ['arrow-up-narrow-wide', 'list-ordered'],
  growth: ['trending-up', 'chart-line', 'sprout'],
  scale: ['scaling', 'trending-up'],
  scalability: ['scaling', 'server'],
  impact: ['zap', 'target'],
  opportunity: ['lightbulb', 'door-open'],
  innovation: ['lightbulb', 'sparkles', 'rocket'],
  idea: ['lightbulb', 'sparkles'],
  launch: ['rocket', 'party-popper'],
  success: ['circle-check', 'trophy'],
  award: ['award', 'trophy'],
  quality: ['badge-check', 'gem'],

  // ── Engineering ──────────────────────────────────────────────────────────
  engineering: ['code', 'wrench'],
  developer: ['code', 'terminal'],
  software: ['code', 'app-window'],
  architecture: ['blocks', 'network'],
  infrastructure: ['server', 'network'],
  platform: ['layers', 'server'],
  cloud: ['cloud', 'cloud-cog'],
  server: ['server', 'hard-drive'],
  network: ['network', 'router'],
  api: ['plug', 'webhook'],
  integration: ['puzzle', 'plug'],
  database: ['database', 'hard-drive'],
  data: ['database', 'chart-column'],
  storage: ['hard-drive', 'database'],
  backup: ['database-backup', 'save'],
  migration: ['arrow-right-left', 'move-right'],
  sync: ['refresh-cw', 'arrow-right-left'],
  pipeline: ['workflow', 'git-branch'],
  deployment: ['rocket', 'package'],
  deploy: ['rocket', 'upload'],
  release: ['package', 'rocket'],
  build: ['hammer', 'package'],
  testing: ['flask-conical', 'check-check'],
  quality_assurance: ['flask-conical', 'badge-check'],
  bug: ['bug', 'triangle-alert'],
  issue: ['circle-alert', 'bug'],
  incident: ['siren', 'triangle-alert'],
  debugging: ['bug', 'search'],
  monitoring: ['activity', 'radar'],
  observability: ['activity', 'chart-line'],
  logging: ['scroll-text', 'file-text'],
  alerting: ['bell', 'siren'],
  performance: ['gauge', 'zap'],
  speed: ['zap', 'gauge'],
  latency: ['timer', 'gauge'],
  throughput: ['gauge', 'chart-column'],
  efficiency: ['gauge', 'zap'],
  optimisation: ['gauge', 'sliders-horizontal'],
  optimization: ['gauge', 'sliders-horizontal'],
  reliability: ['shield-check', 'heart-pulse'],
  uptime: ['heart-pulse', 'activity'],
  availability: ['circle-check', 'server'],
  maintenance: ['wrench', 'settings'],
  configuration: ['settings', 'sliders-horizontal'],
  automation: ['bot', 'workflow'],
  workflow: ['workflow', 'git-branch'],
  process: ['workflow', 'list-checks'],
  version: ['git-commit-vertical', 'history'],
  repository: ['folder-git-2', 'git-branch'],
  mobile: ['smartphone', 'tablet-smartphone'],
  web: ['globe', 'app-window'],
  browser: ['app-window', 'globe'],
  hardware: ['cpu', 'monitor'],
  device: ['monitor', 'smartphone'],
  energy: ['zap', 'battery-charging'],
  power: ['zap', 'plug'],

  // ── AI & analysis ────────────────────────────────────────────────────────
  ai: ['sparkles', 'brain', 'bot'],
  artificial_intelligence: ['brain', 'sparkles'],
  machine_learning: ['brain-circuit', 'chart-scatter'],
  model: ['brain-circuit', 'box'],
  algorithm: ['binary', 'workflow'],
  analytics: ['chart-column', 'chart-line'],
  metrics: ['chart-column', 'gauge'],
  measurement: ['ruler', 'gauge'],
  insight: ['lightbulb', 'chart-line'],
  report: ['file-text', 'clipboard-list'],
  dashboard: ['layout-dashboard', 'chart-column'],
  forecast: ['chart-line', 'cloud-sun'],
  trend: ['trending-up', 'chart-line'],
  benchmark: ['gauge', 'chart-column'],
  research: ['microscope', 'search'],
  experiment: ['flask-conical', 'microscope'],
  statistics: ['chart-pie', 'sigma'],

  // ── Work, time, comms ────────────────────────────────────────────────────
  time: ['clock', 'hourglass'],
  schedule: ['calendar-clock', 'calendar'],
  deadline: ['alarm-clock', 'calendar-clock'],
  planning: ['calendar-days', 'map'],
  meeting: ['users', 'video'],
  communication: ['message-square', 'mail'],
  message: ['message-square', 'send'],
  email: ['mail', 'send'],
  notification: ['bell', 'bell-ring'],
  call: ['phone', 'phone-call'],
  document: ['file-text', 'files'],
  documentation: ['book-open', 'file-text'],
  contract: ['file-signature', 'handshake'],
  agreement: ['handshake', 'file-signature'],
  checklist: ['list-checks', 'square-check-big'],
  task: ['square-check-big', 'list-todo'],
  project: ['folder-kanban', 'clipboard-list'],
  approval: ['circle-check', 'stamp'],
  rejection: ['circle-x', 'ban'],
  blocked: ['ban', 'octagon-x'],
  question: ['circle-help', 'message-circle-question-mark'],
  search: ['search', 'scan-search'],
  filter: ['funnel', 'sliders-horizontal'],
  funnel: ['funnel', 'chart-no-axes-gantt'],
  conversion: ['funnel', 'shuffle'],
  lead: ['user-plus', 'funnel'],

  // ── Place & world ────────────────────────────────────────────────────────
  global: ['globe', 'earth'],
  international: ['globe', 'languages'],
  location: ['map-pin', 'map'],
  region: ['map', 'globe'],
  travel: ['plane', 'map'],
  sustainability: ['leaf', 'recycle'],
  environment: ['leaf', 'tree-pine'],
  health: ['heart-pulse', 'stethoscope'],
  medical: ['stethoscope', 'pill'],
  wellbeing: ['heart', 'smile'],
  culture: ['users', 'heart'],
  community: ['users-round', 'handshake'],
  diversity: ['users-round', 'blend'],
  accessibility: ['accessibility', 'eye'],
  design: ['palette', 'brush'],
  creative: ['palette', 'sparkles'],
  content: ['file-text', 'pen-tool'],
  media: ['image', 'video'],
  video: ['video', 'clapperboard'],
  audio: ['volume-2', 'mic'],
  presentation: ['presentation', 'projector'],
};

/** Words that carry no icon meaning — dropped before suggesting from slide text. */
const STOPWORDS = new Set(
  ('a an and are as at be but by for from has have how in into is it its of on or our so that the their then there these they this to up us was we were what when which who will with you your not no all can more most new now one two use using make makes made get gets need needs help helps just also only than very much many each every some any other'
    .split(' ')),
);

const NAME_SET = new Set(LUCIDE_ICON_NAMES);
/** Alias → canonical, plus every canonical mapped to itself, for one-hop lookup. */
const CANONICAL = new Map<string, string>(Object.entries(LUCIDE_ALIASES));

/** True when `name` is artwork we can actually draw (canonical or alias). */
export function isIconName(name: string): boolean {
  const k = name.trim().toLowerCase();
  return NAME_SET.has(k) || CANONICAL.has(k);
}

/**
 * The name the artwork actually lives under: an alias resolves to its parent,
 * anything else is returned unchanged. Lets a deck saved with a retired name
 * (`alert-triangle`) keep rendering after lucide renames it (`triangle-alert`).
 */
export function canonicalIconName(name: string): string {
  const k = name.trim().toLowerCase();
  return CANONICAL.get(k) ?? k;
}

/** Split a query or a sentence into lowercase word tokens. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter(Boolean);
}

/** Concept lookup that also accepts a plural or a phrase written with spaces
 *  ("machine learning" → machine_learning, "customers" → customer). */
function conceptsFor(word: string): readonly string[] {
  const w = word.trim().toLowerCase().replace(/\s+/g, '_');
  return (
    ICON_CONCEPTS[w] ??
    ICON_CONCEPTS[w.replace(/ies$/, 'y')] ??
    ICON_CONCEPTS[w.replace(/(s|es)$/, '')] ??
    []
  );
}

/**
 * Rank icons for `query`, best first.
 *
 * The order is the whole point — a picker that returns the right icon in row 4
 * is a picker people scroll past. Tiers, most-deliberate first:
 *   0  the query IS an icon name (or an alias for one)
 *   1  a concept the query names          "security" → shield, shield-check, lock
 *   2  a name that STARTS with the query  "chart" → chart-area, chart-bar, …
 *   3  a name with the query as a WORD    "up" → arrow-up, thumbs-up
 *   4  a name containing it anywhere      "cart" → shopping-cart
 *   5  an alias containing it             "home" → house
 * A multi-word query (two tokens or more) must match every token, which is what
 * makes "arrow up" behave like a filter rather than a union.
 */
export function searchIcons(query: string, limit = 300): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const tokens = tokenize(q);
  if (!tokens.length) return [];

  // Ordered buckets rather than one sorted array: within a tier the catalogue's
  // own alphabetical order is the most predictable secondary sort there is.
  const tiers: string[][] = [[], [], [], [], [], []];
  const seen = new Set<string>();
  const take = (tier: number, name: string) => {
    const canonical = canonicalIconName(name);
    if (!NAME_SET.has(canonical) || seen.has(canonical)) return;
    seen.add(canonical);
    tiers[tier].push(canonical);
  };

  if (isIconName(q)) take(0, q);
  for (const name of conceptsFor(q)) take(1, name);
  // A multi-token query also gets each token's concepts, so "customer loyalty"
  // still surfaces heart-handshake even though the pair names no concept.
  if (tokens.length > 1) for (const t of tokens) for (const name of conceptsFor(t)) take(1, name);

  const hay = tokens.length > 1 ? tokens : [q];
  const matchesAll = (name: string, test: (n: string, t: string) => boolean) => hay.every((t) => test(name, t));

  for (const name of LUCIDE_ICON_NAMES) {
    if (matchesAll(name, (n, t) => n.startsWith(t))) take(2, name);
    else if (matchesAll(name, (n, t) => n.split('-').includes(t))) take(3, name);
    else if (matchesAll(name, (n, t) => n.includes(t))) take(4, name);
  }
  for (const alias of Object.keys(LUCIDE_ALIASES)) {
    if (matchesAll(alias, (n, t) => n.includes(t))) take(5, alias);
  }

  return tiers.flat().slice(0, limit);
}

/**
 * Icons worth offering for a slide, read from its own words.
 *
 * This is the useful half of the old keyword flow kept — a starting point — but
 * inverted: the machine PROPOSES and the user disposes, rather than the machine
 * deciding invisibly at build time and the user finding out later. Words are
 * weighted by where they appear (a title says more about a slide than its fifth
 * bullet) and only concept/name hits count, so prose can't flood the list.
 */
export function suggestIcons(text: string, limit = 24): string[] {
  const score = new Map<string, number>();
  const bump = (name: string, by: number) => {
    const canonical = canonicalIconName(name);
    if (!NAME_SET.has(canonical)) return;
    score.set(canonical, (score.get(canonical) ?? 0) + by);
  };

  const words = tokenize(text).filter((w) => w.length > 2 && !STOPWORDS.has(w));
  // Earlier words matter more; the caller passes title first, then bullets.
  words.forEach((word, i) => {
    const positional = 1 + Math.max(0, 1 - i / 40);
    // A concept's first icon is its best; later ones are alternatives, not equals.
    conceptsFor(word).forEach((name, rank) => bump(name, positional * (3 - Math.min(rank, 2) * 0.5)));
    if (NAME_SET.has(word)) bump(word, positional * 2.5);
  });

  return [...score.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name]) => name);
}

/** The catalogue, for a picker that wants to show everything (no query). */
export function allIcons(): readonly string[] {
  return LUCIDE_ICON_NAMES;
}

/**
 * A useful set to open a picker on — the best icon for each concept, in the
 * concept table's own thematic order (security → money → people → business →
 * engineering → analysis → work → place).
 *
 * WHY THIS EXISTS: the catalogue is alphabetical, so "show the whole set" put
 * `a-arrow-down`, `a-arrow-up`, `a-large-small` and thirty alignment glyphs in
 * front of someone who came to find an icon for a sales slide. Nobody browses
 * 1,700 icons from A; they search, or they take something sensible from the
 * first screen. This is that first screen, and it costs no extra data — it's the
 * synonym table read down its first column.
 */
export function commonIcons(limit = 96): string[] {
  const out: string[] = [];
  for (const names of Object.values(ICON_CONCEPTS)) {
    const best = names[0] && canonicalIconName(names[0]);
    if (best && NAME_SET.has(best) && !out.includes(best)) out.push(best);
    if (out.length >= limit) break;
  }
  return out;
}
