# Repository Guidelines

## Project Structure
- `src/` contains the TypeScript application code and styles.
- `src/main.ts` boots the app and wires Pi Web UI, providers, and settings.
- `src/custom-messages.ts` holds custom message renderers and utilities.
- `src/app.css` defines Tailwind imports, theme setup, and app styling.
- `index.html` is the Vite entry page.
- `scripts/apply-local-patches.mjs` applies dependency patches after install.
- `vite.config.ts`, `tsconfig.json`, and `tsconfig.base.json` hold build and TS config.

## Build, Test, and Development Commands
- `bun install` installs dependencies (preferred for this repo).
- `bun run dev` starts the Vite dev server (default at `http://localhost:5173`).
- `bun run dev:force` starts Vite with cache-busting.
- `bun run build` creates a production build in `dist/`.
- `bun run preview` serves the production build locally.
- `bun run check` runs TypeScript type-checking (`tsgo --noEmit`).
- `bun run clean` removes the `dist/` folder.
- `npm run <script>` equivalents are acceptable if you do not use Bun.

## Coding Style and Naming Conventions
- Indentation uses tabs in both `src/*.ts` and `src/*.css`.
- Use `camelCase` for variables/functions and `PascalCase` for classes.
- Prefer `kebab-case` for filenames (example: `custom-messages.ts`).
- Keep imports grouped and minimize unused exports.
- No formatter or linter is configured; match existing patterns.

## Testing Guidelines
- No automated test framework is configured.
- Use `bun run check` before submitting changes.
- If you add tests, document the framework and add a `test` script.

## Commit and Pull Request Guidelines
- Git history is minimal, with no enforced convention; use short, imperative subjects.
- PRs should include a clear summary, verification steps, and screenshots for UI changes.
- Link related issues when applicable and call out any API-key or storage changes.

## Security and Configuration
- API keys are entered via the UI and stored in browser `localStorage`.
- Never commit secrets or log provider keys.
- Keep provider configuration changes documented in the PR description.
