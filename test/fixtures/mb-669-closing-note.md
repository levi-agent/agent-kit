Digest: no limited-reach alarm (too few posts to judge on TikTok and YouTube); 25 TikTok/Instagram rows approved by rule (10+ days per slot); all 13 YouTube rows set to approved (10 days of Shorts, long videos weekly to 2 Jan); nothing posted on YouTube today.

Needs you: approve this PR on GitHub so the YouTube rows can post. `pnpm channels post` turned down today's Short because no row was approved on main. The first upload is a private test either way.

- TikTok today (CEO, private tests, because the profile is not set yet):
  - 17:00 `collection-night-shift`: slides https://pub-BUCKET.r2.dev/wavedance/carousels-v4/collection-night-shift-tt-01.png, then carousels-v3/collection-night-shift-tt-02..06.png. Caption: "Mac wallpapers for the last one in, 23:40. Cascade, Mercury, Torch, Haze, Headline: live wallpapers that draw behind your icons, all from Wavedance. Headline shows any word you type." #latenightwork #macwallpaper #livewallpaper #officenight #pixelart #macsetup #ditherart. AI label ON.
  - 21:00 `wavedance-sound-on-01-rain`: https://pub-BUCKET.r2.dev/wavedance/tiktok-batch-02/wavedance-sound-on-01-rain.mp4. Caption: "Which % would you fall asleep to? Rain from a few drops on a window at 0% to a storm on a tin roof at 100%." #rainsounds #asmr #sleepsounds #oddlysatisfying. AI label off.
- TikTok clip 04 was scheduled in Studio for 30 Nov 17:00 and should be live by now. Its URL is not recorded yet: `pnpm channels posted wavedance tiktok wavedance-tiktok-04-which-one-is-your-monday --url <url>`, and its numbers go into tiktok.health.jsonl. The health check's "0 / 5" comes from that missing file.
- Instagram: same queue files, so the same rows are approved. Nothing posts until the account exists (handle and account id are still tbd).
- Conflict with PR 775: youtube/batch-01.md conflicts textually. Whichever PR merges second keeps this PR's table rows. They already carry PR 775's dates and related videos, plus `approved`, and the resolution keeps 775's line "batch 02 fills 19 and 26 Dec". The resolution commit touches the rows, so Christoph approves that PR again before `post` uploads anything.
- Related video: 01 Rain now goes up on 5 Dec, so Shorts 01 to 06 point at it only once it is live. Set it in Studio after 5 Dec. PR 775 has the same text.
- PR 777's description was rewritten for head 4bba574e0 (all 13 YouTube rows approved).

Details
- Commits f9c833a12 and the YouTube follow-up on work/chore-channels-daily-wavedance-669. `pnpm gates` and `pnpm channels check` pass. PR 777: CI green after three reruns of an npm registry timeout on the runner (no code change).
- YouTube queue: Shorts 01 to 10 (one a day), long videos 01 Rain on 5 Dec, 02 Fire on 12 Dec and 03 Hum on 2 Jan (the weekly slot).
- Health: the TikTok row is in carousels/RESULTS.md. YouTube: `| 2026-12-01 | @wavedanceapp youtube | 0 / 1 | - | - | - | - | - | too few posts to judge | - |`. It is not written anywhere because the kit's `results` is null.
- `channels learn`: no posts with numbers, so the current mix stays. No new items were made because every slot is covered for 10 days or more.

Also noticed
- ops/channels/wavedance/accounts/youtube.json: `results` is null, so `channels health wavedance youtube --write` exits 1. PR 775 leaves it null too.
