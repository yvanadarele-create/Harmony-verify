# De la direction à la création: learner website

Static HTML, CSS and JavaScript modules, with no build step and no dependencies. It talks to `apps/api` (`/v1/learn/...` and `/v1/auth/...`).

## Pages

| Address | What it shows |
|---|---|
| `#/` | The question, the six-lesson path, what the course is not, how access works |
| `#/lesson/:id` | Video (or an honest "not online yet"), the lesson text, the exercise |
| `#/progress` | The learner's path, with finished lessons marked |
| `#/signup`, `#/signin` | Account creation and sign-in |

French or English is chosen from the browser and switched in the header. Progress is kept per language, because the exercises are saved in the language they were written in.

## Running it locally

The API must be running, and some lessons must be published (see `learn:import` / `learn:publish` in `apps/api`). Then:

```powershell
node apps/learn/serve.mjs
```

The site is then at `http://localhost:4200`. `API_ORIGIN` sets where the API is (default `http://127.0.0.1:4000`); `PORT` sets this server's port.

## Deploying: one origin

The session is an HttpOnly cookie, and the API sends no CORS headers on purpose. So the browser must see the site and the API as **one origin**: whatever serves `site/` must also pass `/v1/*` to the API. `serve.mjs` does this in development; a host's rewrite rules or a reverse proxy must do it in production.

Keep the page headers that `serve.mjs` sends, in particular the Content-Security-Policy. The page sets no inline styles or scripts, so a strict policy works.

## Settings in `site/index.html`

- `<meta name="learn-contact">`: where "Write to Yvana" points (a `mailto:` or `https:` link). While it is empty, that link is not shown. Set it only to an address the founder has chosen.

## Tests

```powershell
node --test apps/learn/test/lib.test.mjs
```

These cover the parts with no DOM: rendering the lesson text safely, turning the form into answers, and the objective line. The access rules themselves are tested in `apps/api/test/learn.test.ts`, against Postgres.

## What the site never decides

Whether a lesson is unlocked and whether an exercise is complete both come from the API, which asks the database. The site only displays those answers, so changing it in a browser unlocks nothing.
