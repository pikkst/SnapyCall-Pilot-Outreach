ALTER TABLE "AiSetting" ADD COLUMN "retrievalMode" TEXT NOT NULL DEFAULT 'AUTO';
ALTER TABLE "AiSetting" ADD CONSTRAINT "AiSetting_retrievalMode_check"
  CHECK ("retrievalMode" IN ('AUTO', 'GOOGLE', 'TAVILY', 'DISABLED'));
