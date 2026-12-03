CREATE TABLE "qr_scans" (
	"day" date NOT NULL,
	"code" text NOT NULL,
	"scans" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "qr_scans_day_code_pk" PRIMARY KEY("day","code")
);
