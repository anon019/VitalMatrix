# Changelog

All notable changes to this mini program will be documented in this file.

## [0.6.6] - 2026-12-17

- Switch meal capture to [optimistic detail navigation](docs/releases/2026-12-17-v0.6.6.md) immediately after photo selection, with local hero preview, four-step live upload/vision/evaluation progress, inline upload retry and `1280px` (`78` quality) client compression.
- Streamline meal status polling with HTTP/2, bounded `4000 ms` waits, progressive vision preview cards, incremental recipe updates that preserve active tabs, concurrent processing-meal watches, idle prefetch for thumbnails 4–10 and fixed header contrast, category dots, dynamic score styling and sticky tabs.
- Accelerate startup and tab switches via an in-memory auth session cache, `600 ms` login route probe cap, synchronous SWR first paint across Today/Trends/AI/Settings, `600 s` recommendation reuse and research subpackage preload.
- Upgrade the AI tab with a header regenerate trigger, three-stage thinking banner, collapsible data-completeness summary, category-accented action cards and quick follow-up chat; fix Home radar clipping with animated drawing, batch Trends section mounting and remove per-keystroke `setData` in Settings and journal forms.

## [0.6.3] - 2026-12-15

- Add [local supplement illustrations](docs/releases/2026-12-15-v0.6.3.md) to recent meals and snack details. Combined entries show both products. Split synchronized workout notes into training and post-workout rows with an option to view the original.

## [0.6.2] - 2026-12-15

- Use [snack details](docs/releases/2026-12-15-v0.6.2.md) for historical and new snacks, including photos with legacy scores or recipes. Keep recognition status, estimates and retry controls in the compact layout.

## [0.6.1] - 2026-12-15

- Show recorded portions and available totals on a dedicated [snack detail view](docs/releases/2026-12-15-v0.6.1.md). Skip analysis cards, recipe polling and poster controls for manual supplements.
- Preserve the existing detail link, deletion confirmation and photo analysis for photographed snacks.

## [0.6.0] - 2026-12-14

- Reduce Today and Trends transfers with optional mobile views. Avoid hidden chart work, align long ranges to recent dates and show empty series explicitly.
- Start a meal detail read on tap. Keep the selected card visible and display an early nutrition estimate while the full analysis finishes.
- Watch active analysis and recipe jobs with bounded reads. The client can consume updated details in the same response, with a fallback for older servers.
- Reuse recent dated AI recommendations and guard new results against older responses. Keep the user in control of generation.
- Prioritize the settings profile, distinguish stored device records from live checks and avoid sending a full draft to the view on every input event.
- Load smaller device and quality views, expand details on demand and append only new journal rows.
- Bound the memory cache, isolate login and date changes, discard superseded reads and provide a retry if data changes repeatedly while a page opens.
- Trim unused and superseded styles in all six main package pages.
- Keep incomplete and failed analyses visible without resending uploads. Ignore updates for another meal. If the current meal finishes without a usable detail object, fetch that detail separately.
- Keep read failures recoverable when a device check is interrupted. A stored connection and a live verification have distinct display states.

See the [0.6.0 notes and verification steps](docs/releases/2026-12-14-v0.6.0.md) and the [release index](docs/releases/README.md).

## [0.5.9] - 2026-12-14

- Use a dedicated HTTPS origin for reads, then allow verified connections to carry uploads and media. Preserve the original read deadline when WeChat rejects a domain. Avoid resending uploads and generation requests on a transport error.
- Expose the selected read route and photo analysis timings in the development and trial builds.
- Keep transient startup failures separate from an explicit WeChat domain rejection. Resume direct reads with a bounded backoff and retain the existing origin while recovering.
- Reuse same-day totals from a prepared meal list. Allow either complete response to finish the first view, including when the other request times out.
- Keep same-session previews visible while refreshing older preloads. Preserve opted-in previews on a failed pull to refresh and defer below-screen downloads while choosing or uploading a photo.
- Allow signed media to recover on the original host, bound automatic poster refreshes and stop the upload timer when a previously completed meal comes back immediately.
- Let the detail page wait briefly for a preview or completion. Apply a matching result directly and retain the detail request for older servers.

## [0.5.8] - 2026-12-14

- Accept compact meal previews from either authenticated first-page response. Validate pagination, match late previews by ID and omit duplicate images when scrolling.
- Add an opt-in local preview cache for the first three cards within a single day and login. Keep old records visibly marked during refresh failures.
- Reuse the temporary image and completed analysis on return from a new upload. Guard session changes during compression, upload, list refresh and detail polling.
- Avoid an unavailable object-rest runtime helper observed in WeChat DevTools.

## [0.5.7] - 2026-12-13

- Reduce the first-page preview payload and let the existing daily request return early text on a cold visit. Use a single bounded list retry after a transient failure.
- Defer remote thumbnails until near the viewport, with a signed fallback for unavailable previews.
- Retry failed sections independently. Preserve successful records, pagination and the original freshness window.

## [0.5.6] - 2026-12-13

- Let authenticated foreground visits prepare recent meals independently of dashboard completion. Request HTTP/2 for dashboard and eligible meal reads.
- Reuse ready previews in a single initial view update and finish images below the first three by index. Check session, day and revision before applying results.
- Measure initial text, fresh results and image callbacks separately. Use a metadata check after an ambiguous photo upload response, including gateway errors 520, 522 and 524.

## [0.5.5] - 2026-12-13

- Render recent meal text independently of the image batch. Reuse one first-page read from Today when available, apply late images by meal ID and use first-page coverage when supplied.
- Prevent stale pagination, summary responses and login recovery from overwriting a newer meal list.
- Show local meal loading timings on long press in trial and development builds.

## [0.5.4] - 2026-12-13

- Show compact meal images with the list, keep the first three eager and fall back to signed thumbnails. Reuse previews in memory only.
- Bring back a small camera and album button.
- Format goal and training text into sections, remove fixed duplicate training advice and support longer edits.

## [0.5.3] - 2026-12-13

- Show photo upload progress and optional preliminary food estimates before the full evaluation is ready. Separate recognition from recipe polling.
- Load compact history cards, show recent text while refreshing and enable pagination as soon as the list arrives.
- Allow one timeout retry within the original time budget for read-only history and summaries. Skip unnecessary JPEG compression and reconcile uncertain upload responses with a read-only list lookup.

## [0.5.2] - 2026-12-12

- Show five nutrition averages together, switch charts locally and support expanding all metrics. Reuse chart calculations and enable native intersection observation.
- Prioritize immediate dashboard and AI content, compact meal capture, and show the running channel and version in Settings.
- Keep private content hidden during sign-in recovery. Reuse valid sessions, coalesce retries, and distinguish failed data requests from sign-in errors.

## [0.5.1] - 2026-12-12

- Move the journal helpers and shared research styles to the research subpackage. Keep the same page URLs, storage keys and API contracts.

## [0.5.0] - 2026-12-12

### Changed
- Use authenticated, same-day view snapshots and send only changed view fields. Defer dashboard detail nodes and offscreen trend series.
- Prioritize daily status and actions. Render meal capture and profile data independently of secondary requests.
- Keep period selection, labels and results consistent during rapid switching. Avoid request fan-out when the gateway fails or rate limits apply.

### Fixed
- Keep the last valid view when refreshing fails and display a retry action.
- Distinguish missing deep sleep from a recorded zero. Avoid false alerts when no sleep data is available.
- Preserve profile and goal drafts during refresh and keep list cards visible with reduced motion enabled.

## [0.4.4] - 2026-11-01

### Fixed
- Follow independent `recipes_status` throughout detailed-recipe polling, readiness, retry and poster gating, with legacy status fallback.
- Continue polling when a completed status is followed by a pending detail response; refresh timed-out details on page return.
- Present detailed menus as the completed plan, with full derived summaries or original historical tips available in a separate, labeled disclosure.

### Verified
- The updated authenticated meal response exposes extended nutrient totals and daily progress; no additional client nutrient mapping or second portion conversion is required.
- Keep intake confirmation removed and health-journal flows intact. No automatic completeness flags or backend changes.

## [0.4.3] - 2026-11-01

### Removed
- Nutrition intake-completeness confirmation/revocation UI, dedicated observer and upload invalidation hooks.
- Data Quality confirmation and reconfirmation notices.

### Preserved
- Health-journal entry/editing, food capture, recorded-intake statistics and existing historical records.
- Backend API and research semantics are unchanged; missing confirmation is never replaced with an automatic complete flag.

## [0.4.2] - 2026-11-01

### Fixed
- Normalize today/next-day meal prefixes with either spaces or colons, keeping menu titles clean and date labels visible.
- Add actual meal-detail pull refresh with failure feedback and guaranteed spinner cleanup.
- Distinguish original brief tips from separately generated detailed menus while retaining all content.

### Verification
- Ten meal-detail contract cases and existing UI regression pass; WeChat template/style compilation passes.
- Read-only live response inspection confirms missing extended nutrients are absent from both meal/item DTOs and nested AI fields. No backend changes or production writes.

## [0.4.1] - 2026-11-01

### Added
- Personal-intake food rows and a three-column, twelve-metric nutrition grid with optional micronutrients.
- Full management assessment and priority-ordered actions, with independent daily calorie/protein progress and phase-goal reference copy.

### Fixed
- Prefer meal totals over item sums, label partial sums, preserve real zeroes and show unknown values as `—`.
- Keep portion assumptions and estimate notes fully visible, without applying a second shared-meal conversion.
- Preserve the backend structure score, all existing analysis sections, and simultaneous future meal tips and recipes; never count unrecorded whey.

### Validation
- Eight meal-detail contract cases and five existing regression suites pass; WeChat WXML/WXSS compilation and real historical meal rendering verified.
- Local implementation only; no backend change, reanalysis, upload or publication.

## [0.4.0] - 2026-10-16

### Added
- Data Sources with live Oura connection checks, fresh clipboard authorization links and guarded manual 7/30-day sync.
- Data Quality with catalog coverage, device capabilities, units, dirty dates and bounded visible-page daily-state polling.
- Structured health records for weight, blood pressure, water, caffeine, fatigue, symptoms, medication, supplements and lifestyle events.
- Durable journal operation IDs for exact-content retries, paged history and append-only corrections with conflict recovery.
- Explicit daily nutrition coverage confirmation/revocation and immediate local invalidation after meal changes.

### Fixed
- Distinguish missing nutrition values from zero and label recorded intake as AI estimates.
- Suppress queued fact resubmission and stop research polling on page hide/unload.
- Add unified data-source navigation while retaining existing Polar sync controls.

### Validation
- Six automated test suites, all JavaScript/JSON checks and installed WeChat WXML/WXSS compiler checks.
- Live authenticated and physical-device acceptance remain pending; no WeChat upload or public release performed.

## [0.3.15] - 2026-09-06

### Performance
- Share cold concurrent GET requests and prevent invalidated responses from overwriting newer cache entries.
- Encode query cache keys, guard pagination against duplicate and stale responses, and serialize only appended rows.
- Normalize AI recommendations once and omit unused complete response objects from view state.

### Fixed
- Preserve the public client's polling retry after completed-status detail refresh failures and retain its contract tests.
- Preserve existing nutrition content after network failures, expose retry, and avoid marking failed refreshes as fresh.
- Refresh the displayed date on reentry and accept numeric nutrient strings.
- Read meal analysis and scores from `ai_analysis`, prioritizing nested nutrition and recommendations over obsolete top-level placeholders.
- Preserve all future-menu names, timing, calories, dishes, and menu rationale.
- Bypass meal list/detail caches and prepend uploaded records immediately.
- Clear known local business caches once on upgrade while preserving authentication and image drafts.
- Read image-analysis model metadata from `current_ai_model`; preserve response-driven poster/recommendation models and signed image URLs.

## [0.3.13] - 2026-08-25

### Changed
- Replace the nutrition trend's plain seven-day number row with one mobile-first bar-chart card per metric for calories, protein, carbohydrates, fat, and recorded meals.
- Directly label every bar with its value, weekday, and date, while keeping the recorded-day average prominent in each card header.
- Reuse the nutrition palette for metric identity and give every metric a stable reference scale that expands only when real values exceed it, so all seven days remain comparable without peak-relative distortion.
- Render every health-insight item returned by the backend directly, without truncation, expand/collapse state, or an extra interaction.
- Reduce list and detail `setData` payloads by retaining only template-facing meal fields and one normalized recipe collection.
- Switch the personal mini program to silent WeChat authentication through `POST /api/v1/auth/miniprogram-login`, with no password or user-facing login flow.
- Store token, expiry, auth mode, and login time atomically in an auth-storage v2 session and gate all business requests on that session.
- Remove the user-facing logout action; API tokens remain an internal transport detail rather than a product login flow.

### Fixed
- Render missing nutrition days as explicit `--` states instead of making a sparse series look like a complete numeric trend.
- Remove full-height gray nutrition bar tracks so bar height represents the value itself rather than progress inside a decorative background.
- Stop masking a failed settings-profile request with default values, and stop logging full health-response payloads in the developer console.
- Move inline Today-page style fallbacks into the existing normalized view model so the DevTools CSS analyzer no longer reports false syntax errors.
- Restore the nutrition trend empty state when the backend has no recorded values instead of always creating five empty metric cards.
- Migrate legacy empty-user tokens and known business caches once while preserving unrelated local state and pending image drafts.
- Deduplicate concurrent authentication and 401 refreshes globally, replay each failed business request at most once, and stop immediately for 403, 422, 429, 500, 502, and 503 responses.
- Replace indefinite authentication loading with a compact retry state across Today, Trends, Nutrition, AI, and Settings.

### Verified
- Check mixed, sparse, one-day, and empty seven-day nutrition payloads for stable-scale percentages, direct labels, and empty-state behavior.
- Check that three or more health strengths and weaknesses are all retained and that no insight toggle exists.
- Check JavaScript syntax, repository whitespace integrity, and confirm WeChat DevTools reports zero project-source problems after hot compilation.
- Confirm first launch makes one `wx.login` and one `/miniprogram-login`, concurrent callers share one authentication Promise, invalid codes are retried once, concurrent 401 responses share one refresh, and second 401/403 responses do not loop.

### Known validation limitation
- Final live-data and physical-device checks are recorded after the backend `miniprogram-login` deployment is available in WeChat DevTools.

## [0.3.12] - 2026-08-23

### Changed
- Give future breakfast, lunch, dinner, and snack tabs distinct symbols, muted tints, and active accents while retaining the existing nutrition-detail layout.
- Show explicit calorie, protein, carbohydrate, and fat reference percentages in the daily nutrition summary.

### Fixed
- Format nutrition upload `meal_time` as local `YYYY-MM-DD HH:mm`, matching the backend's strict multipart parser.
- Stop using `Date.prototype.toISOString()` for meal uploads so Singapore and other non-UTC device times are not shifted before submission.
- Centralize the upload date-time formatter in `utils/date.js` and use it for both explicit and default upload timestamps.
- Recognize English backend meal types such as `breakfast`, `lunch`, and `dinner` instead of falling back to the same apple symbol.
- Keep recorded-intake rings and bars rendered when `partial_day=true`; partial-day state now changes the explanation instead of hiding the visualization.

### Verified
- Check local date-time formatting, zero padding, multipart field mapping, JavaScript syntax, and repository whitespace integrity.
- Confirm the upload state machine still produces one guarded multipart request and does not retry automatically.
- Confirm in WeChat DevTools that partial-day intake renders colored 34%–46% progress and future meals render as breakfast `🌅`, lunch `☀️`, and dinner `🌙`.

## [0.3.11] - 2026-08-22

### Changed
- Gate poster generation on `recommendation_status=completed`, with an explicit prerequisite message while the future-three-meal plan is still pending or failed.
- Refresh short-lived signed poster URLs through the ordinary non-force poster endpoint whenever users reopen a poster or the displayed image URL fails.
- Use `content_digest` to remount updated poster pixels, record and display `layout_version`, and retain verified nutrition metrics only for the image accessibility label.
- Add a 3:4 loading placeholder while keeping the poster itself natural-width `mode="widthFix"`, vertically scrollable, and clear of the safe-area action footer.

### Fixed
- Preserve the backend's actual HTTP 422, 429, and 502 error messages instead of assuming every 429 response means the daily quota is exhausted.
- Save the original `poster_url` file without Canvas redraw, screenshot capture, fixed-pixel sizing, or secondary compression.
- Treat `generated=false` as a successful cached-poster response and replace the previous signed URL immediately after a confirmed force regeneration.

### Verified
- Check JavaScript syntax, WXML bindings, WXSS structure, poster state-machine behavior, and whitespace integrity.
- Confirm a real `generated=false` `nutrition-poster-v9` response opens without force generation, renders the complete 3:4 image, and keeps safe-area actions outside the poster.

## [0.3.10] - 2026-08-21

### Changed
- Restore a high-contrast, technology-oriented deep-green hero on the AI page and reintroduce friendly recommendation symbols without returning to the old purple starfield.
- Turn nutrition macro ratings into consistently aligned semantic capsules with fixed height, inset highlight, and a stable status dot.
- Read the settings health goal and training plan from the user profile, allow editing both values, and persist them through `PUT /api/v1/user/profile`.
- Scale the settings gear artwork inside its existing 81×81 canvas so its optical size matches the AI, nutrition, trend, and today icons.

### Fixed
- Prevent the AI title and settings title from rendering dark text on a deep-green background due to incomplete late-file CSS overrides.
- Remove the displaced label-background effect around “适中 / 充足 / 偏高” in nutrition analysis.
- Stop presenting a hard-coded “降脂降胆固醇” card as though it were the user's saved backend configuration.

### Verified
- Confirm the AI title, generation badge, summary, and recommendation cards render with readable contrast in WeChat DevTools.
- Confirm the settings page displays the live server health goal, exposes the edit state, and renders the corrected tab icon size.
- Confirm a live dinner detail renders aligned “适中 / 充足 / 偏高” capsules while preserving meal analysis and future meal data.

## [0.3.9] - 2026-08-21

### Fixed
- Disable `lazyCodeLoading: requiredComponents` after reproducing a WeChat DevTools state where tab shells rendered but page JavaScript never initialized and AppData contained no Page instances.
- Restore dashboard and all tab data rendering after the developer-tool account token expired and the simulator was reopened.

### Verified
- Confirm live dashboard values including readiness 81, sleep 6h13m, HRV 29ms, resting heart rate 59bpm, and three recorded meals.
- Confirm the trends page renders nutrition, training, sleep, activity, and recovery sections, and the nutrition page renders 1679 kcal, 87.2g protein, and recent meal records.

## [0.3.8] - 2026-08-21

### Changed
- Route recommendation-status requests directly through the uncached request layer and explicitly force-refresh meal details after completion.
- Preserve canonical `ingredients` and `cooking_steps` arrays alongside timing, flavor, experience, portion, and protein recipe fields.
- Present recommended dishes as independent bordered cards, with meal-level flavor, experience, and pairing rationale grouped at the footer.
- Align pending copy with “识图完成，饮食建议生成中” and expose “重新生成建议” as a recommendation-only failure action.

### Fixed
- Prevent the shared 10–30 minute GET cache or an older in-flight detail response from hiding newly completed recommendations.
- Standardize historical detail-image failure on `imageLoadFailed` and keep missing image URLs from being requested repeatedly during the app session.
- Confirm the active mini-program and server-poster request path contain no `recommendations.next_meals` reads; only `next_meal_recipes` is used for current detail content.

## [0.3.7] - 2026-08-21

### Changed
- Start recommendation-status polling on a strict two-second cadence after the upload response is handed to the meal detail page.
- Render recipe ingredients as wrapping tags and cooking instructions as separately numbered steps across string, array, and compatible object payloads.

### Fixed
- Wait for any in-flight detail request before forcing the final refresh when recommendation generation completes.
- Replace failed historical list thumbnails and detail photos with a stable “历史图片不可用” fallback without automatically re-requesting missing media.

## [0.3.6] - 2026-08-21

### Changed
- Rebuild the nutrition-detail hierarchy around a single meal overview, compact score presentation, explicit analysis sections, and a clearer future-24-hour recommendation flow.
- Turn future dishes into a numbered menu list with portions and nutrients, and show missing backend recipe details once per meal instead of repeating empty rows.
- Add page-specific visual refinement to the dashboard, trends, nutrition capture, AI guidance, and settings pages without changing their backend data contracts.
- Replace technical AI model and backend URL labels with consumer-facing generation time and service status copy.

### Fixed
- Collapse an unavailable meal photo into a compact explanatory fallback after one refresh attempt instead of preserving a large blank hero.
- Normalize next-day meal labels to stable breakfast, lunch, dinner, and snack tabs while retaining complete menu titles in the content area.
- Add consistent pressed states, safer action hierarchy, long-page navigation rhythm, and clearer empty or unavailable-content treatment across the mini program.

## [0.3.5] - 2026-08-21

### Changed
- Replace full-menu titles in the three-column recommendation switcher with concise meal-period labels and icons.
- Move each complete menu title into the selected recommendation card so it can wrap naturally without crowding the navigation.
- Display backend-provided portion and protein values for every recommended dish.

### Fixed
- Stop rendering empty ingredient, cooking-step, and health-benefit rows when those optional fields are absent.
- Show an explicit unavailable-detail state instead of blank labels, while accepting additional compatible recipe field aliases.

## [0.3.4] - 2026-08-21

### Changed
- Restore all nutrition, Polar training, Oura sleep, activity, and recovery trend groups to one continuous page instead of rendering only the selected category.
- Add a compact trend index for quick scrolling while keeping every trend group mounted and visible.
- Restore the nutrition page's warm Natural Table palette, organic background decoration, meal-time emojis, animated bowl loading state, colorful macro accents, and richer meal cards.
- Keep nutrition trend cards full-width for readability while restoring the surrounding visual hierarchy.

### Fixed
- Prevent users from mistaking hidden trend groups for removed movement, sleep, or nutrition data.
- Preserve the two-stage upload state, recommendation polling, timeout recovery, and upload deduplication while restoring the earlier nutrition UI.

## [0.3.3] - 2026-08-21

### Added
- Add independent two-second recommendation-status polling with a 90-second foreground limit and lifecycle cleanup on page hide or unload.
- Add recommendation-only retry and confirmed force-regeneration actions without re-uploading or re-analyzing the meal image.
- Add future-24-hour recipe timing, flavor profile, experience note, and menu rationale presentation.

### Changed
- End the blocking upload state as soon as the backend returns the meal's core recognition and nutrition analysis.
- Show pending, failed, and long-running recommendation states inside the recommendation card while keeping the completed meal analysis interactive.
- Replace confirmation questions with read-only confidence, portion-assumption, and uncertainty context.
- Replace the small-image timeout suggestion with a record-recovery flow that refreshes recent meals before showing a delayed-response message.

### Fixed
- Prevent duplicate multipart submissions during image selection, compression, upload, and ambiguous timeout recovery.
- Treat missing legacy analysis status as completed and safely normalize missing recommendation arrays without blanking the detail page.
- Preserve and display every identified food returned by the backend, including mushroom-and-pork and grilled-sausage items in the latest meal response.

## [0.3.2] - 2026-08-21

### Changed
- Unify the dashboard, trends, nutrition, AI, detail, and settings pages around the established green health-product palette with calmer surfaces and compact information hierarchy.
- Replace the trends page's all-at-once layout with category navigation and render only the active metric group.
- Display every nutrition trend metric as a full-width row with a seven-day series instead of a two-column card grid.
- Replace decorative starfields, glows, emoji-led controls, and nonessential continuous animations with restrained data-oriented labels and press feedback.
- Defer seven-day heart-rate-detail requests until the sleep trend is opened.

### Fixed
- Recover the settings page when login state becomes available after page initialization instead of leaving a permanent blank screen.
- Keep the nutrition detail, meal-plan switcher, poster preview, and backend-adapted fields intact while applying the new visual hierarchy.

## [0.3.1] - 2026-08-21

### Changed
- Show every backend-provided follow-up meal through a compact meal switcher instead of truncating `next_meal_recipes` to the first item.
- Replace model/version and legacy-upgrade UI with a concise meal brief and user-facing nutrition content.
- Simplify poster preview status text while preserving backend-verified calorie and macro values.

### Fixed
- Accept current and compatible dish calorie/content field aliases and hide unavailable dish calories instead of displaying `0 kcal`.
- Keep follow-up meal labels driven by the backend so dinner, snack, or next-day breakfast are represented accurately.
- Remove backend model labels from nutrition list cards and detail scores.

## [0.3.0] - 2026-08-21

### Added
- Add WeChat-code authentication through `POST /api/v1/auth/wechat-login`.
- Add dashboard nutrition priority cards, AI action entry, metric-specific Oura source dates, and five nutrition trend series.
- Add signed nutrition-media URL resolution with bounded refresh after an expired image or poster URL.
- Add editable profile fields for gender, birth month, and weight using the optimized profile API.
- Add on-demand backend poster generation, cached-result awareness, full poster preview, album saving, friend sharing, and confirmed force regeneration.
- Add calorie ranges, analysis confidence, user-confirmation questions, uncertainty notes, and progressive disclosure to nutrition details.
- Add AI recommendation regeneration with the backend-returned model and generation time.

### Changed
- Read all current and historical AI model labels from backend data; mark legacy meal analyses explicitly.
- Treat partial nutrition days as recorded intake, calculate weekly/trend averages only from recorded days, and interpret Oura activity durations as minutes.
- Show AI recommendation source date, stale state, prompt version, and data completeness without client-side date fallback.
- Use `GET/PUT /api/v1/user/profile` for user profile data.
- Prioritize `next_meal_recipes` and remove dependencies on `next_meals` and `next_meal_menu`.
- Reorder AI guidance into nutrition, sleep recovery, activity training, and health knowledge.
- Expose the existing settings page in the tab bar so profile fields are reachable.
- Keep the established online visual language while adding the new profile, nutrition, AI, and poster states.

### Fixed
- Send the required date range to `/api/v1/trends/overview` and exclude zero-meal dates from recorded-day averages.
- Replace missing historical meal thumbnails with a stable placeholder after one page-wide signed-URL refresh.
- Keep nutrition detail content visible when poster generation fails and provide an inline retry.
- Keep meal details on screen when loading fails instead of navigating away.
- Prevent duplicate poster generation and reserve `force=true` for the confirmed regenerate action.
- Download posters and verify their real dimensions before saving to the photo album.

## [0.2.1] - 2026-03-25

### Fixed
- Prevent duplicate first-screen loads caused by `onLoad` and `onShow` both firing full data fetches.
- Add global re-login deduplication and auth-state cleanup for 401 responses.
- Replace UTC-based date generation with local-date helpers to avoid wrong-day requests near midnight.
- Stop automatic background refresh from showing success toasts on the index and AI pages.
- Fix nutrition summary meal counts to use backend summary fields instead of current-page list inference.
- Invalidate nutrition caches after upload and delete so the list and summary stay in sync.
- Avoid image error noise on nutrition detail pages when a meal has no photo.

### Improved
- Defer trends heart-rate recovery loading until after primary content is rendered.
- Add per-page in-flight load guards to reduce duplicate requests and redundant loading state changes.
- Clarify the Polar authorization entry so the UI does not imply an unsupported in-mini-program flow.

## [0.2.0] - 2026-03-05

### Added
- Request caching, layered loading, and performance-oriented page optimizations.
