# Mini program release notes

[Project guide](../../README.md) · [Changelog](../../CHANGELOG.md)

Select a version to read its notes. Dates refer to the documented changes. WeChat upload, trial selection, review and public release are separate steps. A note alone does not confirm any of them.

| Version | Date | Main change |
| --- | --- | --- |
| [0.6.6](2026-12-17-v0.6.6.md) | 2026-12-17 | Optimistic meal photo flow, AI follow-up chat, and app-wide speed & UI polish |
| [0.6.3](2026-12-15-v0.6.3.md) | 2026-12-15 | Supplement thumbnails and readable training notes |
| [0.6.2](2026-12-15-v0.6.2.md) | 2026-12-15 | Dedicated snack view for all historical and new snacks |
| [0.6.1](2026-12-15-v0.6.1.md) | 2026-12-15 | Compact details for manually recorded snacks |
| [0.6.0](2026-12-14-v0.6.0.md) | 2026-12-14 | Nine-page performance and bounded status updates |
| [0.5.9](2026-12-14-v0.5.9.md) | 2026-12-14 | Dedicated API route and in-app timings |
| [0.5.8](2026-12-14-v0.5.8.md) | 2026-12-14 | First three inline previews and optional device storage |
| [0.5.7](2026-12-13-v0.5.7.md) | 2026-12-13 | Compact cards and first-response handling |
| [0.5.6](2026-12-13-v0.5.6.md) | 2026-12-13 | Parallel dashboard and recent-meal reads |
| [0.5.5](2026-12-13-v0.5.5.md) | 2026-12-13 | Text-first history and image recovery |
| [0.5.4](2026-12-13-v0.5.4.md) | 2026-12-13 | Compact photo button and recent records |
| [0.5.3](2026-12-13-v0.5.3.md) | 2026-12-13 | Photo preparation and upload progress |
| [0.5.2](2026-12-12-v0.5.2.md) | 2026-12-12 | Build channel, version and sign-in states |
| [0.5.1](2026-12-12-v0.5.1.md) | 2026-12-12 | Research-only helpers and styles |
| [0.5.0](2026-12-12-v0.5.0.md) | 2026-12-12 | Today actions and page layout |
| [0.4.4](2026-11-01-v0.4.4.md) | 2026-11-01 | Independent recipe status and recovery |
| [0.4.3](2026-11-01-v0.4.3.md) | 2026-11-01 | Removal of daily intake confirmation controls |
| [0.4.2](2026-11-01-v0.4.2.md) | 2026-11-01 | Reanalysis labels and meal planning |
| [0.4.1](2026-11-01-v0.4.1.md) | 2026-11-01 | Food items, portions and nutrient coverage |
| [0.4.0](2026-10-16-v0.4.0.md) | 2026-10-16 | Data Sources, Data Quality and Health Journal |
| [0.3.15](2026-09-06-v0.3.15.md) | 2026-09-06 | Request deduplication and list pagination |
| [0.3.13](2026-08-25-v0.3.13.md) | 2026-08-25 | Nutrition trend charts |
| [0.3.12](2026-08-23-v0.3.12.md) | 2026-08-23 | Meal time format and upload contract |
| [0.3.11](2026-08-22-v0.3.11.md) | 2026-08-22 | Poster availability after recommendations |
| [0.3.10](2026-08-21-v0.3.10.md) | 2026-08-21 | AI and Settings layout and goals |
| [0.3.9](2026-08-21-v0.3.9.md) | 2026-08-21 | Component loading compatibility |
| [0.3.8](2026-08-21-v0.3.8.md) | 2026-08-21 | Recommendation status freshness |
| [0.3.7](2026-08-21-v0.3.7.md) | 2026-08-21 | Recommendation polling schedule |
| [0.3.6](2026-08-21-v0.3.6.md) | 2026-08-21 | Meal overview and detail hierarchy |
| [0.3.5](2026-08-21-v0.3.5.md) | 2026-08-21 | Recipe tabs and date labels |
| [0.3.4](2026-08-21-v0.3.4.md) | 2026-08-21 | Continuous trends view |
| [0.3.3](2026-08-21-v0.3.3.md) | 2026-08-21 | Early nutrition results |
| [0.3.2](2026-08-21-v0.3.2.md) | 2026-08-21 | Consistent layout across the six original pages |
| [0.3.1](2026-08-21-v0.3.1.md) | 2026-08-21 | Multiple follow-up meals |
| [0.3.0](2026-08-21-v0.3.0.md) | 2026-08-21 | Profile, nutrition, AI and poster contracts |
| [0.2.1](2026-03-25-v0.2.1.md) | 2026-03-25 | Local dates, session expiry and loading states |

The [0.2.0 entry](../../CHANGELOG.md#020---2026-03-05) has no standalone release note. The index only lists versions with a note in this directory.

## Earlier README entries

These historical instructions describe the version named in each entry. Use the [project guide](../../README.md) for current setup. For example, 0.4.3 removed the daily intake confirmation controls introduced in 0.4.0.

<details>
<summary>0.5.9 · Dedicated API route and in-app timings</summary>

- Register both HTTPS origins in the WeChat request, uploadFile and downloadFile lists. Files switch to the dedicated origin after a successful check on the current network. The existing site remains available if the route fails. Never disable domain verification to ship a build.
- A fresh homepage preload can satisfy the first nutrition view, including today's totals, weekly coverage and the first three previews. A stale same-session preload can serve as a placeholder for up to 30 minutes within the same day while the page refreshes.
- A manual refresh retains the last successful snapshot on failure. Logging out and changing meal records still invalidate it. Offscreen thumbnails pause while the tab is hidden or a photo is being processed.
- The detail page requests a bounded status wait and can receive the completed meal in that response. The older status and detail flow remains available.
- In a development or trial build, long-press 最近记录 to see the route, response and image timings. After a new upload, long-press its meal type on the detail page to check preparation, transfer, save acknowledgement, preview and completion times. Diagnostics stay on the page and never start another analysis.

</details>

<details>
<summary>0.5.8 · First three inline previews and optional device storage</summary>

- On a cold meal view, the existing daily and list reads can both return the first three compact previews. A matching late response can fill missing images. The scroll batch skips those first three.
- Settings → Data management offers an optional same-day cache of three small JPEG previews. The default remains memory only. Closing the switch, clearing the cache or changing sessions removes the saved previews.
- Keep a new meal's temporary image visible while the analysis runs. Start checking status after 300 ms and update the originating card on completion. Uploads are never automatically replayed after an authentication change.

</details>

<details>
<summary>0.5.7 · Compact cards and first-response handling</summary>

- Cold entry requests ten cards with up to three inline previews. When no text is ready, the daily summary can also supply the cards. A slow preview read no longer forces a second independent text request.
- Keep the daily text request open while the preview read can reconnect once. Start remote thumbnails below the first three near the viewport. Retain the current page and cards when retrying missing statistics.
- In development or trial, long-press 最近记录 to compare first visible text, the fresh list, and three image callbacks.

</details>

<details>
<summary>0.5.6 · Parallel dashboard and recent-meal reads</summary>

- Today starts one authenticated meal preview read alongside the dashboard, even on a fresh install. With a ready response, Meals sends the date, cards, weekly coverage and first three images to the view in one update. It fills the remaining thumbnails after that update completes.
- On a slow connection the app can keep same-session text visible while the preview read finishes. Long-press 最近记录 in trial or development to distinguish page entry, text refresh, image callbacks and available network metrics.
- With an uncertain gateway response after an upload, the app checks recent metadata before suggesting a refresh. This check never resends the photo.

</details>

<details>
<summary>0.5.5 · Text-first history and image recovery</summary>

- A cold meal list can show text while small images are in flight. The first available set of cards renders immediately. The app reuses one recent request from Today and reads weekly coverage with the first page.
- Same-day text stays available within a login while the page refreshes. Images stay in memory only. New uploads and manual refresh supersede outstanding reads.
- In development and trial builds, long-press 最近记录 for local timing. This action sends no requests and stores no photos, headers or measurements.

</details>

<details>
<summary>0.5.4 · Compact photo button and recent records</summary>

- A compact button opens the camera or photo library. The history page requests up to ten embedded JPEG previews on a cold page and renders the first three immediately. Unsupported images fall back to signed media.
- First-page previews can be reused in memory for 30 minutes within the same session and day. Text snapshots exclude image data and media URLs.
- Settings displays health goals and training as separate sections. The editor preserves the original text and matches the server limits of 500 and 1000 characters.

</details>

<details>
<summary>0.5.3 · Photo preparation and upload progress</summary>

- Capture skips redundant JPEG compression for small files. Upload progress ends when the record is saved. Food identification and nutrition evaluation continue in the background.
- The detail page shows the local photo, then preliminary estimates when available. It reads status until the analysis is saved. Recipe updates run separately. Leave the page and reopen the record to check later.
- Recent meals use `compact=true` and refresh on entry. The first ten text cards can appear immediately within the same authenticated session and local day for up to 30 minutes. Signed media links and detailed responses stay out of this snapshot.
- If the upload response is lost, the app checks recent meals. Refresh the list before attempting another upload.

</details>

<details>
<summary>0.5.2 · Build channel, version and sign-in states</summary>

- The Settings header shows the WeChat channel and app version, even when sign-in is pending.
- Trends opens with five nutrition averages and one selected chart. Tap a metric to switch or expand all five. Cached bundles reuse computed charts.
- Today shows local read time or a previous-data label. Meal capture supports photos and gallery selection. AI summaries appear above the data coverage breakdown.
- On a connection failure, use the reconnect button or pull down on any main tab. Both actions share the same sign-in attempt.

</details>

<details>
<summary>0.5.1 · Research-only helpers and styles</summary>

- Load the journal form helpers and research-only stylesheet with the research subpackage. Shared date, request and dashboard helpers stay in the main package.

</details>

<details>
<summary>0.5.0 · Today actions and page layout</summary>

- Today leads with the daily status and actions. The data-quality and journal links follow them. Collapsed details mount on demand.
- Today, Trends and AI reuse authenticated same-day snapshots. Refreshing retains the current content. A failed refresh offers a retry.
- Trends supports 7, 14 and 30 days, with continuous scrolling and section navigation. Offscreen chart series load near the viewport.
- Meal capture, daily totals, history and weekly coverage can render independently. Settings displays the profile while Polar status loads.
- Run `node --test tests/*test.*` for all regressions. The 30-day fixture in `tests/first-render.test.js` checks the initial view transfer budget and repeat updates.

</details>

<details>
<summary>0.4.4 · Independent recipe status and recovery</summary>

- Bind independent `recipes_status` for detailed-menu loading, completion, failure, retry and poster readiness; retain `recommendation_status` fallback for older responses.
- Show initial tips while recipes are pending. Once ready, present the complete recipe cards as the primary plan and keep the returned summary behind a clearly labeled secondary control.
- Recognize the server's `详版摘要·非独立菜单` marker; historical independently generated tips retain their original label and full text.
- Verified the updated live meal response now exposes all twelve nutrition-grid totals and `ai_analysis.recommendations.daily_progress`. Keep null/zero semantics, personal portions and the meal structure score independent.
- Reconcile status/detail lag and reload after a timed-out page returns. Intake confirmation remains removed; research completeness remains unknown without backend evidence, with no automatic confirmation.

</details>

<details>
<summary>0.4.3 · Removal of daily intake confirmation controls</summary>

- Remove intake-completeness confirmation/revocation controls, their dedicated status polling and meal-change invalidation logic.
- Remove reconfirmation prompts from Data Quality. Keep food capture, daily nutrition, weekly recorded-day counts and health-journal entry/editing.
- Preserve existing historical confirmations and backend data. The frontend does not automatically mark intake complete; backend coverage/quality semantics will be aligned separately.

</details>

<details>
<summary>0.4.2 · Reanalysis labels and meal planning</summary>

- Normalize colon-separated and space-separated reanalysis menu titles; keep today/next-day labels distinct from dish titles.
- Add real pull-to-refresh to meal detail, retaining content on errors and always stopping the refresh indicator.
- Label preserved simple tips separately from detailed recipes, since the two returned recommendations may name different menus.
- Live verification confirmed the reanalyzed meal changes; missing micronutrients are absent from the actual response, including `ai_analysis`, rather than hidden by the grid. The current endpoint does not yet expose the advertised extended nutrient contract.

</details>

<details>
<summary>0.4.1 · Food items, portions and nutrient coverage</summary>

- Meal detail prioritizes `food_items`, with legacy `identified_foods` compatibility, personal-portion assumptions and the full estimate note.
- Add a three-column nutrition grid for fiber, sugar, fats, vitamins and minerals. Meal totals win; fallback sums retain unknowns and label partial coverage. Null is displayed as `—`, never zero.
- Keep the backend meal-structure score independent of daily calorie/protein progress; unrecorded whey is not included.
- Preserve the complete assessment, insights, prioritized actions, macro analysis and future recipes/tips. Show the user-specified phase goals as reference copy, separate from returned progress targets.
- Regression: `node --test tests/nutrition-contract.test.cjs` plus the five existing suites; WeChat template/style compilation and real historical meal rendering verified. Local changes only, not published.

</details>

<details>
<summary>0.4.0 · Data Sources, Data Quality and Health Journal</summary>

- Add Data Sources and Data Quality under Settings, plus Today shortcuts for quality and health records.
- Check Oura connection live, copy a fresh authorization link on demand, and offer guarded 7/30-day manual sync.
- Display catalog coverage, source capabilities, research units and recent daily quality without polling the heavy catalog globally.
- Record weight, blood pressure, water, caffeine, fatigue, symptoms, medications, supplements and lifestyle events with UTC+8 timestamps.
- Persist each journal operation before sending; retry identical facts with the same external ID and correct records through append-only version chains.
- Add explicit nutrition coverage confirmation/revocation, invalidate local confirmation after meal changes, and distinguish recorded AI estimates from full-day coverage.
- Poll only visible daily-state views every five seconds for at most one minute; keep manual refresh after the window expires.
- Keep null nutrition values distinct from zero.

**Validation**

Run `node tests/research-contract.test.js` plus the five existing test suites documented in the release notes. The installed WeChat WXML/WXSS compilers also validate all page templates and styles. Live JWT reads, OAuth round trip and physical-device acceptance remain pending because DevTools is signed out and its automation port is disabled. No production health facts were written during automated verification.

</details>

<details>
<summary>0.3.15 · Request deduplication and list pagination</summary>

- deduplicate concurrent requests, prevent stale cache writes, and append only unique new meal rows
- preserve existing content on failed refresh, with a visible retry action
- reduce AI view payloads and repeated normalization
- read meal scores, identified foods, and future menus from `ai_analysis`
- bypass meal list/detail caches, prepend uploaded records, and migrate local business caches once
- read image-analysis model metadata from `current_ai_model`; retain signed image URLs

</details>

<details>
<summary>0.3.13 · Nutrition trend charts</summary>

- replace the nutrition trend number strip with five truthful seven-day small-multiple bar charts
- keep daily values visible above each bar, label weekdays and dates directly, and mark missing days as `--`
- show recorded-day averages separately, align all seven days to a stable per-metric scale, and omit decorative full-height gray tracks
- render all health-insight items directly with no truncation or expand/collapse interaction
- keep list and detail view models compact so full AI payloads are not repeatedly serialized through `setData`
- use `/api/v1/auth/miniprogram-login` for silent fixed-user WeChat authentication with no password, login page, or logout workflow
- migrate legacy empty-user tokens and known business caches through auth storage v2 without clearing pending local image drafts
- serialize concurrent login and 401 refresh work, replay each business request at most once, and show an explicit retry state instead of an endless skeleton

</details>

<details>
<summary>0.3.12 · Meal time format and upload contract</summary>

- format nutrition upload `meal_time` as local `YYYY-MM-DD HH:mm`, matching the backend multipart contract
- keep the selected meal time in the device timezone instead of converting it to UTC with `toISOString()`
- centralize upload date-time formatting in the shared date utility and retain the existing single-upload guard
- distinguish future breakfast, lunch, dinner, and snack recommendations with meal-specific symbols, muted tints, and active states, including English backend enum values
- keep recorded calorie and macro intake visible for partial days, with semantic color fills and explicit reference-progress percentages

</details>

<details>
<summary>0.3.11 · Poster availability after recommendations</summary>

- keep the poster-generation entry disabled until the future-three-meal recommendation reaches `completed`
- refresh the short-lived signed poster URL through the ordinary cached-poster endpoint whenever the preview is reopened or a displayed URL fails
- remount the poster image when `content_digest` changes, retain the 3:4 natural-ratio `widthFix` presentation, and reserve a safe-area action footer
- save the original `poster_url` without Canvas processing, keep verified metrics accessibility-only, and expose `layout_version` for online-version diagnosis
- preserve backend messages for poster HTTP 422, 429, and 502 responses instead of rewriting every error as a quota failure

</details>

<details>
<summary>0.3.10 · AI and Settings layout and goals</summary>

- restore high-contrast deep-green headers on the AI and settings pages after a partial CSS override made dark text disappear against dark backgrounds
- refine nutrition-rating labels into consistently aligned status capsules with semantic color, inset highlight, and no displaced external shadow
- replace the settings goal placeholder with the server-backed `health_goal` and `training_plan`, including a real edit-and-save flow used by AI and nutrition analysis
- normalize the settings tab icon's optical size to the other four navigation icons while preserving the existing icon style
- reintroduce friendly nutrition, recovery, activity, and knowledge symbols inside the cleaner AI recommendation hierarchy

</details>

<details>
<summary>0.3.9 · Component loading compatibility</summary>

- disable page-level `requiredComponents` lazy loading after confirming the current WeChat DevTools could mount static page frames without creating Page instances
- restore real dashboard, trends, nutrition, AI, and settings data rendering after developer-tool login recovery
- verify the dashboard and nutrition pages against live API responses in WeChat DevTools instead of relying only on static checks

</details>

<details>
<summary>0.3.8 · Recommendation status freshness</summary>

- bypass the shared GET cache entirely for recommendation-status polling and explicitly force the final meal-detail refresh
- align the pending and failed recommendation states with the two-stage backend flow, including recommendation-only retry
- preserve and render all future-meal timing, flavor, experience, portion, protein, ingredient, and cooking-step fields
- present every recommended dish as an independent recipe card and keep flavor notes and menu rationale at the meal-card footer
- standardize failed detail images on the `imageLoadFailed` state while retaining the session-level missing-media circuit breaker

</details>

<details>
<summary>0.3.7 · Recommendation polling schedule</summary>

- start recommendation-status polling two seconds after upload recognition completes, then force-refresh the meal detail when recommendations finish
- render recipe ingredients as wrapping tags and cooking instructions as individually numbered steps instead of concatenated paragraphs
- replace failed historical meal images with a stable “历史图片不可用” state and stop automatic 404 refresh loops

</details>

<details>
<summary>0.3.6 · Meal overview and detail hierarchy</summary>

- redesign the nutrition-detail hierarchy around one compact meal overview, clearer analysis sections, and a calmer future-24-hour recommendation flow
- replace the repeated missing-recipe placeholders with one honest backend-availability note, while keeping all returned portions and nutrients visible
- collapse failed meal photos into a compact fallback instead of leaving a large blank hero, and retain a single signed-media refresh attempt
- refine the dashboard, trends, nutrition capture, AI guidance, and settings surfaces with consistent section rhythm, press feedback, consumer-facing copy, and softer data cards
- remove model and backend URL details from consumer UI while preserving all underlying API adaptations

</details>

<details>
<summary>0.3.5 · Recipe tabs and date labels</summary>

- make future-meal tabs show concise breakfast, lunch, and dinner labels instead of squeezing full menu names into three narrow columns
- keep the complete menu title in the selected meal card and expose backend-provided portion and protein values for each dish
- hide empty ingredient, cooking-step, and health-benefit rows while clearly identifying recipe details that the backend did not provide
- support additional compatible ingredient and cooking-step aliases when future backend responses include them

</details>

<details>
<summary>0.3.4 · Continuous trends view</summary>

- restore nutrition, training, sleep, activity, and recovery trends to one continuously scrollable page
- add a non-exclusive trend index that jumps to each section without hiding or unloading the others
- restore the nutrition page's Natural Table visual language, meal emojis, organic background, steam loading animation, and colorful nutrition accents
- retain the v0.3.3 two-stage upload, recommendation polling, timeout recovery, and duplicate-submission protection
- keep nutrition trend metrics full-width while restoring the richer surrounding trend presentation

</details>

<details>
<summary>0.3.3 · Early nutrition results</summary>

- show meal recognition and core nutrition results as soon as upload returns, without waiting for future-diet recommendations
- poll recommendation status independently every two seconds, stop after 90 seconds, and clean up on page hide or unload
- retry only the recommendation endpoint after recommendation failure; image upload and recognition are never repeated
- recover ambiguous client upload timeouts by refreshing recent meals before asking the user to try again
- remove user-confirmation questions while retaining confidence, portion assumptions, and uncertainty notes
- support current and legacy recommendation shapes without treating temporarily empty recipe arrays as meal failures

</details>

<details>
<summary>0.3.2 · Consistent layout across the six original pages</summary>

- unified all six pages around the established green health-product palette and a calmer data-first hierarchy
- changed nutrition trends from two cards per row to one full-width metric per row
- added trend-category switching so only the active group is rendered, with heart-rate detail deferred until sleep is opened
- redesigned AI recommendations without the purple starfield, glow effects, or continuous decorative animation
- simplified nutrition capture, nutrition detail, and settings into consistent white surfaces with restrained green accents
- fixed the settings page remaining blank when login restoration completed after initial page creation

</details>

<details>
<summary>0.3.1 · Multiple follow-up meals</summary>

- display every backend-provided follow-up meal instead of truncating the list to one recipe
- add a compact meal switcher so lunch, dinner, snack, or next-day meals remain easy to scan
- remove model names, legacy-analysis labels, and upgrade controls from consumer nutrition screens
- turn the top-level analysis conclusion into a concise meal brief with the full analysis below
- support additional dish calorie and content field aliases without rendering misleading `0 kcal` values
- simplify poster status copy while retaining backend-verified nutrition metrics and full scrolling

</details>

<details>
<summary>0.3.0 · Profile, nutrition, AI and poster contracts</summary>

- switched mini program authentication to `/api/v1/auth/wechat-login`
- preserved signed nutrition-media query strings and added bounded expired-link recovery
- added dashboard nutrition priority cards, metric-specific source dates, and minute-based sedentary display
- added five nutrition trend series with averages calculated only from recorded days
- exposed the backend model, stale-source date, prompt version, and data completeness in AI guidance
- adapted user profile reads and updates to `/api/v1/user/profile`
- exposed profile and device settings through the main tab bar
- moved nutrition posters to the on-demand backend generation flow
- added full-height poster preview, safe-area actions, complete-image saving, and retry states
- prioritized calorie ranges, confidence, confirmation questions, and concise health insights
- switched next-meal content to `next_meal_recipes` and reduced it to one focused menu
- reorganized AI recommendations into nutrition, recovery, activity, and health knowledge

</details>
