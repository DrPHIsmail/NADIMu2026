# Field workflow update, 18 November 2026

Built from `18253daa3a91b2ad536c184d9745f5a3a694a16a`, in this order: record preservation, complete form and error states, visual redesign. No production database migration is required.

## Record preservation

- Pending and rejected records now use committed IndexedDB transactions. The UI reports a device save only after the transaction completes.
- Logout and session expiry detach the current account's queue. They do not erase it. Another account cannot view or send those records.
- Existing localStorage queues migrate atomically. Invalid legacy content is retained and produces a visible error. A migration marker prevents reimporting old records.
- Visit IDs stay stable across offline sends, retries and correction of rejected records. The server's existing idempotency checks remain authoritative.
- Drafts preserve all form fields, selections, contact details and GPS, scoped to account and operation. They restore after reload or login with the same account.
- Draft reset, rejected-record removal and replacement with a new revisit require an explicit choice in the interface. Device storage errors keep the current form available.
- Simultaneous sends use Web Locks where available. Independent queued writes use database transactions, with cross-tab change notifications.

Device data still depends on the browser profile. Clearing site data, uninstalling the browser, or browser storage eviction can remove unsent records. This release does not add a cloud backup of drafts. Signing out is safe for preservation but does not erase the original account's local medical records from the device.

## Form and error states

The form retains all original operational fields: team, five visit statuses, symptoms, full warning-sign labels, screened/symptomatic/referred/sample counts, names and telephone numbers, patient notes, representative details, GPS accuracy/source, field actions, Abate, breeding potential, pamphlets and stock QR linking.

Storage, submission, missing reference data, stale/offline data and server rejections have visible recovery paths. The form cannot submit without the symptom, warning-sign and field-action reference lists. A rejected visit can be opened, corrected and resent with its original ID. A verified operation hides field entry; server enforcement remains unchanged.

## Visual implementation

The supplied Figma direction is implemented in the existing static application: warm neutral background, Jakarta text, Instrument Serif headings, dark primary actions, larger touch controls, desktop rail and a five-item mobile navigation bar. The staff directory remains accessible from the mobile account menu.

The dashboard emphasizes coverage, symptoms, QR responses and open follow-up tasks. Detailed indicators, reports and exports remain available. The hourly chart counts non-voided visits on the most recent recorded day, in Malaysia time. It has no invented hourly target. QR responses remain counts, without an undefined response percentage.

The map plots actual stored coordinates with the latest visit status. It does not imply road geometry or an outbreak boundary. The caption distinguishes current status from the existing ever-visited coverage calculation. A point opens premise details, revisit and follow-up actions, plus an external road-map link.

## Assets

The design icons in `web/assets/design/` were exported from the user-supplied Figma document `sypQDtC6lHx0vhCbTsUGen`. No design screenshot is used as an interface asset. The existing official emblem is retained.

Fonts are self-hosted, including their SIL Open Font License files:

- Plus Jakarta Sans, from `@fontsource-variable/plus-jakarta-sans@5.3.0`.
- Instrument Serif, from `@fontsource/instrument-serif@5.3.0`.

The new modules, icons, styles and fonts are included in the version 1.1.0 offline app shell. No external CDN, runtime package or new API permission is required.

## Validation and continuation

- Eight storage regression cases cover migration, account separation, quota failure, concurrent writes, auth pauses, rejection/retry, account changes during sending and draft scoping.
- Browser tests cover the original operational workflow plus full draft restoration, logout/account changes, device failure, rejected-record correction, expired sessions and reference-list recovery.
- The layout audit covers 360, 375, 390, 768 and 1280 pixel widths, including all tabs, dialogs and the resident portal.
- All existing SQL test files are run against the unchanged migrations.
- Manual preview checks cover the complete field form, status-dependent fields, a recorded GPS point and navigation from the point to its follow-up task.

Local verification uses synthetic records and PostgreSQL 18.6 with Chromium 153. GitHub CI uses its existing PostgreSQL 17 and Playwright setup. The local dev server now applies SQL through the existing `pg` dependency, so its browser tests do not require a separate `psql` binary. The SQL and load-test shell scripts still use the PostgreSQL client tools.

Review the branch before merging. The existing Pages workflow deploys after a successful CI run on the default branch. Do not clear browser site storage during the transition. If reverting the frontend, first synchronize pending records; the previous version cannot display the new IndexedDB queue, although the stored records remain on the device.

Final local result: 18 browser scenarios passed, all eight storage cases passed,
all six SQL test files passed, and the five-viewport layout audit reported zero
defects. CSS compilation, unique HTML IDs and offline shell paths were checked.
Real iPhone Safari, Android installation and hosted Supabase Realtime have not
been exercised in this local test environment; they remain deployment smoke
checks. Browser tests exercised the app's polling fallback.
