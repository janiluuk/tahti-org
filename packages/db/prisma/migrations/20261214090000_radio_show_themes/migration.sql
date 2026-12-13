CREATE TABLE "channel"."RadioShowTheme" (
    "id" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "coverUrl" TEXT,
    "soundIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "genres" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RadioShowTheme_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RadioShowTheme_channelId_idx" ON "channel"."RadioShowTheme"("channelId");
ALTER TABLE "channel"."RadioShowTheme" ADD CONSTRAINT "RadioShowTheme_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "channel"."Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "channel"."RadioShowSlot" (
    "id" TEXT NOT NULL,
    "themeId" TEXT NOT NULL,
    "dayOfWeek" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    CONSTRAINT "RadioShowSlot_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RadioShowSlot_themeId_idx" ON "channel"."RadioShowSlot"("themeId");
ALTER TABLE "channel"."RadioShowSlot" ADD CONSTRAINT "RadioShowSlot_themeId_fkey" FOREIGN KEY ("themeId") REFERENCES "channel"."RadioShowTheme"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "core"."InternetRadioPlay" (
    "id" TEXT NOT NULL,
    "programmingUrl" TEXT NOT NULL,
    "title" TEXT,
    "artist" TEXT,
    "playedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InternetRadioPlay_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InternetRadioPlay_programmingUrl_playedAt_idx" ON "core"."InternetRadioPlay"("programmingUrl", "playedAt");
