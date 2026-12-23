-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "offerId" INTEGER;

-- CreateTable
CREATE TABLE "Offer" (
    "id" SERIAL NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "templateName" VARCHAR(512) NOT NULL,
    "language" VARCHAR(20) NOT NULL,
    "template" JSONB NOT NULL,
    "values" JSONB NOT NULL,
    "image" BYTEA,
    "imageType" VARCHAR(20),
    "mediaId" VARCHAR(255),
    "mediaAt" TIMESTAMPTZ(3),
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "pauseReason" VARCHAR(300),
    "createdById" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Offer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfferRecipient" (
    "offerId" INTEGER NOT NULL,
    "contactId" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "OfferRecipient_pkey" PRIMARY KEY ("offerId","contactId")
);

-- CreateIndex
CREATE INDEX "Offer_status_idx" ON "Offer"("status");

-- CreateIndex
CREATE INDEX "OfferRecipient_offerId_status_idx" ON "OfferRecipient"("offerId", "status");

-- CreateIndex
CREATE INDEX "Message_offerId_sentAt_idx" ON "Message"("offerId", "sentAt");

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Offer" ADD CONSTRAINT "Offer_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRecipient" ADD CONSTRAINT "OfferRecipient_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "Offer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OfferRecipient" ADD CONSTRAINT "OfferRecipient_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

