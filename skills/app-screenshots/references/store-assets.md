# Store asset specifications

Checked 2026-10-18 against Apple's pages linked below. Apple changes these
every autumn: re-check the source before trusting a number here, and update
the date when you do.

## Screenshot classes (iPhone)

From [screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/):

| Class | Portrait sizes | Status | Compositor size |
|---|---|---|---|
| Dynamic Island (medium display) | 1206x2622, 1179x2556 | **Required**: "at least one screenshot" | `6.3` |
| Dynamic Island (large display) | 1320x2868, 1290x2796, 1260x2736 | Optional | `6.9`, `6.7` |
| Face ID (large display) | 1284x2778, 1242x2688 | Optional | `6.5` |
| iPhone Duo, inner display | 2007x2853 | Optional; required from April 2027 for apps built with the iOS 27.1 SDK or later | `duo-inner` |
| iPhone Duo, outer display | 1398x2034 | Same | `duo-outer` |

The Face ID class is its own older slot (`APP_IPHONE_65`): a 1242x2688 frame
does not satisfy a Dynamic Island requirement, and one uploaded to a Dynamic
Island slot is rejected.

Smaller classes fall back to scaled versions of larger ones, but the page lists
**no fallback for iPhone Duo**: a Duo set has to be made from Duo captures
(Xcode 27.1 simulator). Submitting one puts an "optimized for iPhone Duo" badge
on the product page.

## iPad

Only if the app supports iPad (`ios.supportsTablet` in the app config). The required class is
13" at **2064x2752** or 2048x2732 portrait (2752x2064 or 2732x2048 landscape); 12.9" and 11"
fall back to scaled 13" screenshots. The compositors render iPhone sizes only, so an iPad set
needs its own captures and a size added to `SIZES` in `compose.mjs` before it can be composed.


Up to 10 screenshots per class, `.png`/`.jpg`, no alpha. Up to 3 app previews,
15 to 30 s; Duo previews upload at 886x1920 portrait
([app preview specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/app-preview-specifications)).

**Display types `eas metadata:push` knows** stop at `APP_IPHONE_67`, which
takes both large Dynamic Island sizes. So 1290x2796 (`6.7`) is the largest set
pushable from git; 1320x2868 (`6.9`) is the sharpest, kept as the source of
record and uploaded by hand if wanted.

**The required class goes in `APP_IPHONE_61`.** App Store Connect accepted a
1206x2622 set under that display type and processed it (November 2026, uploaded
through the App Store Connect API); a later `eas metadata:push` with the set
declared under `APP_IPHONE_61` synced without error and left it intact. Nothing
in eas-cli checks pixel sizes, so read the sets back after every push
(`eas metadata:pull`, or the API). eas-cli has no Duo display type at all; Duo
screenshots go up by hand in App Store Connect for now.

## Creative assets: product page header and search results

Two optional images per localization, new with iOS/iPadOS 27, made by default for every iOS
submission. From [creative assets specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/creative-assets-specifications)
and [managing assets](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-your-app-store-assets),
read 2026-11-29. The safe areas are on that page only: the App Store Connect API's spec list
(`GET /v1/appAssetLibraryRefData`) confirms the sizes, formats and the no-alpha rule but carries
no safe area. The 1920x1280 safe area is the largest one halved, not an Apple figure:

| Asset | Size | Art safe area (x, y, w, h) | API placement type |
|---|---|---|---|
| Product page header | 3840x1646, 21:9, PNG | 1097, 493, 1646x661 | `PRODUCT_PAGE_HEADER_ASSET` |
| Search results | 3840x2560, 3:2, PNG/JPG | 836, 765, 2168x1030 | `APP_STORE_SEARCH_RESULTS_ASSET` |
| Search results, smallest | 1920x1280, 3:2 | 418, 383, 1084x515 (the above halved) | same |
| Universal | 5244x2950, 16:9, PNG | 1921, 660, 1402x962 (not centred vertically) | either |

- **No alpha** in any of them. Video exists too (header 3840x1646, search 3:2, both loop muted);
  `video` makes those.
- **The safe area is what every crop keeps.** Apple shows the image cut to different
  orientations and devices; only the art safe area survives all of them. The focal point and any
  words sit inside it; outside it only ground that may be cut. Each size has its own safe area, so
  each is laid out, never scaled from another.
- **Where they show:** the header at the top of the product page; the search asset in search
  results. Without a search asset, search shows in-app events, previews and up to three
  screenshots, which is why frames 1 to 3 still have to work as a group. Both are usable on custom
  product pages and in product page optimization tests.
- **What to show:** one idea, the app's own hero: the real thing a person does in it (the object
  they play, the screen they act on, a widget or Live Activity rendered from its real layout),
  drawn with the app's own renderer, not a mockup. The same story as screenshot 1. Little or no
  text; if any, a short phrase in every listing language. The listing rules below apply.

**Render path.** Start from `templates/creative-asset.html`: a landscape page that reads the size
and safe area from its query (`?asset=&w=&h=&sx=&sy=&sw=&sh=&lang=`), lays the hero out inside the
safe area and sets `window.creativeReady = true` once it has drawn. `&guides=1` outlines the safe
area while designing. Then:

```bash
node <skill>/scripts/render-creative.mjs --page <app>/creative.html --out <dir> \
  --name <app> --locales en,de --sheet <dir>/contact-sheet.png
```

It renders header, search, search-small and universal per locale as `<name>-<size>-<lang>.png`,
flattened and size-checked, plus a contact sheet with each safe area dashed. Look at the sheet
before anything is uploaded.

**Upload.** The API takes them: reserve `POST /v1/appAssetLibraryImages` (`fileName`, `fileSize`,
`category: CREATIVE_ASSETS`, relationship `assetLibrary` = the app id), PUT the upload operations,
`PATCH uploaded: true` **without** `sourceFileChecksum` (refused there), wait until the image
leaves `PROCESSING`, then `POST /v1/appAssetLibraryPlacements` with the placement type,
`placementGroup: DEFAULT_PROFILE` and the `appStoreVersionLocalization`. A placement cannot be
edited: delete it (and its image) and place again. `GET
/v1/appStoreVersionLocalizations/{id}/placements` reads them back; `?include=image` on a placement
gives the file name. `eas metadata` does not know these assets.

## Rules for every asset

[Asset best practices](https://developer.apple.com/app-store/asset-best-practices/)
apply to screenshots, previews, headers and search assets alike: no prices,
discounts, URLs or copyright symbols; no unverifiable claims or awards; no
other platforms' or marketplaces' logos or references; no Apple recognitions
(Editor's Choice, App of the Day, and so on); 4+ age rating.
