## KPlanner

Standalone schedule planner for King Abdulaziz University students. Powered by the KAUIndex API.

### Getting Started

```bash
pnpm install
pnpm dev
```

Set `VITE_BASE_URL` in `.env` to point at the KAUIndex api (defaults to `https://api.kauindex.com`). Set `VITE_API_URL` to the KStacks API (`https://api.kstacks.org`, or `https://dev-api.kstacks.org` for dev builds in `.env.dev`) for sign-in, cloud sync, and sharing. Production and dev images build with `--mode prod` / `--mode dev` and read `.env.prod` / `.env.dev`.

### Building for production

```bash
pnpm build
pnpm preview
```

### Stack

- TanStack Router + Start
- React 19
- Zustand (persisted schedule state)
- shadcn/radix + Tailwind CSS v4
- Vite
