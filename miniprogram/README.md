# Health Mini Program

- Current version: `0.6.6`
- [Current release notes](docs/releases/2026-12-17-v0.6.6.md) · [Version index](docs/releases/README.md) · [Changelog](CHANGELOG.md)

This directory is the WeChat mini program. Open it at the level of [app.json](app.json). The backend runs separately.

## Run locally

1. Open this directory in WeChat DevTools. Keep an existing local `project.config.json`. For a new workspace, copy [the template](project.config.json.example) to `project.config.json` and use the AppID for your own app.
2. Configure the HTTPS origins in [utils/config.js](utils/config.js). Register both origins for `request`, `uploadFile` and `downloadFile` in WeChat. Keep domain checks on. The dedicated origin must support the same API and signed media as the original.
3. Compile the app. Check the channel and version in Settings. Exercise history and navigation with existing records before testing a new photo.
4. Keep local AppIDs, `project.private.config.json`, `.claude/`, credentials, IDE state and personal data out of shared files.

## Find a page

| Area | Entry points | Implementation notes |
| --- | --- | --- |
| Daily views | [Today](pages/index/index.js) · [Trends](pages/trends/trends.js) · [AI](pages/ai/ai.js) | Mobile summaries, chart windows and dated recommendations |
| Meals | [Nutrition](pages/nutrition/nutrition.js) · [Meal detail](pages/nutrition-detail/nutrition-detail.js) · [Snack detail](pages/nutrition-detail/snack-detail.wxml) | Photo analysis and a compact view for recorded snacks |
| Account | [Settings](pages/settings/settings.js) | Profile, goals, device checks and data controls |
| Research subpackage | [Data Sources](packageResearch/data-sources/data-sources.js) · [Data Quality](packageResearch/data-quality/data-quality.js) · [Health Journal](packageResearch/health-journal/health-journal.js) | Connection state, daily coverage and versioned entries |

Open the diagrams in a browser. The [frontend architecture](docs/diagrams/miniprogram-frontend-architecture.html) covers the six main pages and three research pages. The [nutrition flow](docs/diagrams/nutrition-analysis-poster-flow.html) follows a photo from selection to the final result. See the [research contract](personal-health-dataset-miniprogram.md) for refresh, correction and compatibility rules.

## Verify a change

Run the offline regression suite from this directory with Node.js 20 or later.

```sh
node --test tests/*test.*
```

In a development or trial build, long-press **最近记录** for list and preview timings. For a newly uploaded meal, long-press its meal type on the detail page. Record preparation, transfer, acknowledgement, preview and final completion separately. Inspecting the timings does not start analysis.

For comparisons, keep the account, network, version and cache state explicit. Time both a cold visit and a return visit. Count failed attempts and check all three thumbnails. Use a separate device run to validate phone performance.

## Recent Updates In 0.6.6

- Selecting a meal photo navigates immediately into the detail page with a local hero preview, four-step live progress, `1280px` client compression and inline retry on upload errors, removing the blocking pre-upload overlay.
- Meal status polling removes artificial startup delays, uses HTTP/2 with bounded `4000 ms` waits, renders vision food breakdowns early, patches recipe updates incrementally without resetting selected tabs and fixes detail theme contrast, food dots and sticky tabs.
- Cold launch and tab switching add in-memory session caching, a `600 ms` login route probe ceiling, synchronous SWR first frames across Today/Trends/AI/Settings, `600 s` recommendation reuse and research subpackage preloading from Today.
- The AI page adds a header regenerate action, three-stage thinking banner, collapsible data-completeness pill and quick follow-up chat, alongside Home radar sizing/animation fixes, batched Trends mounts and shared shimmer skeletons.

## Previous Updates In 0.6.3

- Recent meals and snack details use matching local illustrations for whey and creatine. Training notes show the workout and intake separately, with the original text available on demand.
- All snack records, including older photo entries, open in the compact snack view. Time, portions, nutrition and notes come from the existing record. Photo recognition progress and retries stay on this view. Breakfast, lunch and dinner retain their full analysis.

## Previous Updates In 0.6.0

- Today and Trends request smaller mobile responses. Charts reuse their layout, open on the latest dates and pause drawing when hidden. Empty metrics keep their place without displaying false zeroes.
- Meals prepare the selected detail while the page opens. During analysis, previews can show food weights, calories and macronutrients. Recipe updates arrive with the status response when supported. Returning to the list keeps a pending meal in view.
- The AI tab can reuse a recent dated recommendation from Today. The displayed source date still distinguishes older advice. Manual refreshes request new data.
- Settings gives profile and goals priority over device checks. Saved authorization and a live connection are separate states. Goal and journal editors keep drafts out of per-keystroke view updates.
- The research pages start a read when tapped and reuse fresh results briefly. Coverage details and journal pages render incrementally. A pull refresh bypasses a completed cached result.
- Request and view caches are scoped to the session and date. A change to the relevant data invalidates stale reads. The diagnostic switch for saving small meal images remains off by default.
