-- Per-school toggle: show Vitaran Learning branding on report/rank cards and PDFs.
ALTER TABLE "schools"
ADD COLUMN "use_vitaran_branding" BOOLEAN NOT NULL DEFAULT true;
