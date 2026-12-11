-- Per head-office toggle: Vitaran branding for linked schools' report/rank cards.
ALTER TABLE "head_offices"
ADD COLUMN "use_vitaran_branding" BOOLEAN NOT NULL DEFAULT true;
