# AliceSW for LNReader

A TypeScript source plugin for AliceSW (爱丽丝书屋), targeting LNReader 2.1.5.

## Current implementation

- Latest catalogue: requests AliceSW's `/search?sort=latest&page=N` listing.
- Search: uses the site's `/search?q=...` query route and page parameter.
- Novel metadata: title, cover, author, summary, genres, and completion status.
- Chapter reading: extracts the chapter text without translating it.
- Metadata translation: Chinese titles, author names, descriptions, tags, and chapter labels are translated to English when the translation service responds. Results are cached in memory; on translation failure, the original text is retained.

## Validation

The GitHub Actions workflow checks formatting, lint, TypeScript compilation, and runs LNReader's official live-site plugin checker against AliceSW.

A green compile is not proof that the site parser is correct. The detail-page chapter directory still needs verification against the site's expanded chapter list before this source should be treated as complete or published for installation.

## Source

- `plugins/chinese/alicesw.ts` — plugin implementation
- `.github/workflows/validate.yml` — validation workflow
