# AliceSW for LNReader

A TypeScript source plugin for discovering and previewing novels from AliceSW (爱丽丝书屋), targeting LNReader 2.1.5.

## Features

- Latest catalogue: requests AliceSW's `/search?sort=latest&page=N` listing.
- Search: uses the site's `/search?q=...` query route and page parameter.
- Novel metadata: title, cover, author, translated description, category, tags, completion status, total chapter count, and displayed word count.
- Chapter preview: lists only the first three chapter titles. Those entries can still be opened in LNReader as short reading previews.
- Full-book handoff: the novel description includes the AliceSW detail URL and instructions to paste it into https://linktoepub.com/.
- Metadata translation: Chinese titles, author names, descriptions, tags, and preview chapter titles are translated to English when the translation service responds. Results are cached in memory; on translation failure, original text is retained.
- Chapter prose is never translated.

## Scope and limitations

This plugin does not download EPUBs and does not fetch the complete chapter catalogue. LinkToEpub is a separate website: open it yourself and paste the AliceSW novel-detail URL shown in the novel description. The plugin API does not provide a custom external-site button.

## Validation

The GitHub Actions workflow checks formatting, lint, TypeScript compilation, and runs LNReader's official live-site plugin checker against AliceSW.

## Source

- `plugins/chinese/alicesw.ts` — plugin implementation
- `.github/workflows/validate.yml` — validation workflow
