// Run these one-time commands to bootstrap the project.
# Root (once)
npm install

# Backend (once)
cd backend && npm install

# Generate Prisma client
cd backend && npx prisma generate

# Create the SQLite DB and apply migrations (creates dev.db)
cd backend && npx prisma migrate dev --initial

# Run seed (creates admin / applies defaults)
cd backend && npx tsx prisma/seed.ts

# Run backend dev server
cd backend && npm run dev