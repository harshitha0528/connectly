-- CreateEnum
CREATE TYPE "MemberRole" AS ENUM ('ADMIN', 'MEMBER');

-- AlterTable
ALTER TABLE "ConversationMember" ADD COLUMN     "role" "MemberRole" NOT NULL DEFAULT 'MEMBER';
