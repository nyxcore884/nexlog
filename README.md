# NYX Backend

Express.js backend for the NYX Inventory Platform.

## Quick Start

```bash
# Install
npm install

# Development
npm run dev

# Build
npm run build

# Production
npm start
```

## Environment Variables

Copy `.env.example` to `.env` and configure:

```
PORT=8787
DATABASE_URL=postgres://user:password@host:5432/dbname
GEMINI_API_KEY=your-api-key
```

## API Endpoints

- `GET /api/health` - Health check
- `GET /api/me` - Current user
- `POST /api/sim/bootstrap` - Initialize demo data
- `POST /api/sim/session` - Run scan simulation
