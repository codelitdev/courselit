# Website page scripts

These scripts write some of the pages of [courselit.app](https://courselit.app) into `frontlit/pages`, and their pictures into `frontlit/assets`. FrontLit publishes those files like any other page; it doesn't know about or run the scripts.

**Nothing runs automatically.** After changing something here, run the script and commit its output as well.

## Which pages to edit where

| Page | Where to edit it |
| --- | --- |
| `compare/*`, `compare`, `course-platform-fees` | `comparison-pages/`, then run its `build.mjs` |
| `integrations/*`, `integrations` | `integration-pages/`, then run its `build.mjs` |
| Every other page | Its file in `frontlit/pages` |
| Header menu, footer, redirects, summary for AI tools | `frontlit/site.json` |

A file's path is its address: `frontlit/pages/integrations/zoom.json` is `/integrations/zoom`. The page at `/integrations` is `integrations.json`, beside the folder.

Don't edit the generated pages in `frontlit/pages`: the next run overwrites them.

## Commands

```sh
node scripts/website/comparison-pages/build.mjs
node scripts/website/integration-pages/build.mjs
```

Add `--check` to see whether the pages are up to date without writing them.

## Updating a comparison

Competitor facts are in `course-platforms.mjs`, `community-platforms.mjs` and `self-hosted-platforms.mjs`; CourseLit's own are in `courselit.mjs`. Read the sources linked there again, update the facts and the `checked` date, and always include fees and sales cuts next to a price.

CourseLit's prices also appear on pages that aren't generated, such as `pricing.json`, and in `site.json`. Update those by hand.

## Adding a page

1. Add its data and, for an integration, its official logo in `integration-pages/logos`. Run `integration-pages/artwork.mjs` to draw the logo's pictures.
2. Run the `build.mjs`. It stops with a message, after writing the page, because the page has no sharing image yet.
3. Run `site-pages/social-images.mjs <page>`, for example `integrations/zoom`, to draw the sharing image, then the `build.mjs` again.
4. Link to the page from `frontlit/site.json` if it belongs in the menu or footer.

The comments at the top of the two picture scripts list the tools they need. `site-pages/blocks.mjs` holds the code the builders share.
