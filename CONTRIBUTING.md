# Contributing

Thank you for helping. Small pull requests are the easiest to review.

## Set up

```sh
npm ci
npx playwright install chromium
npm test
npm run typecheck
```

Tests and type checks build first, because some tests run the built command. All tests take a minute or two, because they use real browsers; `npx vitest run test/unit.test.ts` takes a few seconds.

## The three rules

**Only blame old data when everything else works.** An error that also comes with an empty browser or with new data has another cause.

**Never say "ok" without knowing it.** An empty snapshot, or a page that fails for everybody, is "could not check".

**No login gets into a snapshot.** The files are kept in git.

## Where things are

| File | Job |
|---|---|
| `src/save.ts` | One snapshot: start the app, run the seed script, write the file |
| `src/capture.ts` | Reading what the browser has stored, and what Playwright cannot save |
| `src/clean.ts` | Taking out logins |
| `src/encoded.ts` | The two forms in which Playwright writes values that JSON does not know |
| `src/check.ts` | All snapshots and pages, and whether old data is the cause |
| `src/visit.ts` | One page in a new browser: waiting, and what goes wrong |
| `src/shapes.ts`, `src/hints.ts` | What is stored in another form now, and by which library |
| `src/tag.ts` | The files of an old version, from its git tag |
| `src/app.ts` | Starting and stopping the app |
| `src/open.ts` | Looking at the app with old data |
| `src/browser.ts` | Finding the Playwright of the project, and loading scripts |
| `src/guard.ts` | Which addresses may be used |
| `src/config.ts`, `src/cli.ts` | The config file and the command |
| `src/report.ts`, `src/github.ts` | Text, comment and job summary |

## Tests

`check` and `save` have small apps for one case each, `app` starts and stops programs, `cli` runs the real command on the sample app, and `unit` has the details. A bug fix needs a test that fails without it.

## Good first contributions

- A result that is wrong, or a problem with old data that was missed
- A login that got into a snapshot: its name or its form, for `src/clean.ts`
- A [hint](docs/hints.md) for another library, such as Dexie or Pinia
- How your app shows that it is loading, in your language, for `src/visit.ts`
