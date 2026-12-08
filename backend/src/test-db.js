import prisma from "./config/prisma.js";

async function testConnection() {
  try {
    await prisma.$connect();

    console.log("Successfully connected to PostgreSQL!");

    const result = await prisma.$queryRaw`SELECT 1`;

    console.log("Database test result:", result);
  } catch (error) {
    console.error("Database connection failed:", error);
  } finally {
    await prisma.$disconnect();
  }
}

testConnection();