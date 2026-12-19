import { PrismaClient } from '@prisma/client'

// Single Prisma instance for the whole process.
export const prisma = new PrismaClient()
