const express = require("express");
const { S3Client, GetObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const ffmpeg = require("fluent-ffmpeg");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { pipeline } = require("stream/promises");

const app = express();
app.use(express.json());

const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.CLOUDFLARE_R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.CLOUDFLARE_R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY,
  },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
  forcePathStyle: true,
});

app.get("/health", (req, res) => res.json({ status: "ok" }));

// Convertit un fichier WAV en MP3 128kbps et retourne une presigned URL
app.post("/convert", async (req, res) => {
  const key = req.headers["x-internal-key"];
  if (key !== process.env.INTERNAL_API_KEY) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  const { r2Key, userId } = req.body;
  if (!r2Key) return res.status(400).json({ error: "r2Key manquant" });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "frameslate-"));
  const localInput = path.join(tmpDir, "input" + path.extname(r2Key) || ".wav");
  const localOutput = path.join(tmpDir, "output.mp3");

  try {
    console.log(`Converting ${r2Key} to MP3...`);

    // 1. Télécharger depuis R2
    const getCommand = new GetObjectCommand({
      Bucket: process.env.CLOUDFLARE_R2_BUCKET,
      Key: r2Key,
    });
    const response = await s3.send(getCommand);
    await pipeline(response.Body, fs.createWriteStream(localInput));
    console.log(`Downloaded ${r2Key}`);

    // 2. Convertir en MP3 128kbps mono (suffisant pour transcription)
    await new Promise((resolve, reject) => {
      ffmpeg(localInput)
        .audioCodec("libmp3lame")
        .audioBitrate(128)
        .audioChannels(1)
        .audioFrequency(16000)
        .format("mp3")
        .output(localOutput)
        .on("start", cmd => console.log("FFmpeg:", cmd))
        .on("end", resolve)
        .on("error", reject)
        .run();
    });

    console.log(`Converted to MP3`);

    // 3. Uploader le MP3 vers R2
    const mp3Key = r2Key.replace(/\.[^.]+$/, "") + "_converted.mp3";
    const mp3Buffer = fs.readFileSync(localOutput);

    await s3.send(new PutObjectCommand({
      Bucket: process.env.CLOUDFLARE_R2_BUCKET,
      Key: mp3Key,
      Body: mp3Buffer,
      ContentType: "audio/mpeg",
    }));

    // 4. Générer presigned URL pour AssemblyAI
    const signedUrl = await getSignedUrl(s3, new GetObjectCommand({
      Bucket: process.env.CLOUDFLARE_R2_BUCKET,
      Key: mp3Key,
    }), { expiresIn: 7200 });

    console.log(`Done: ${mp3Key}`);
    res.json({ mp3Key, mp3Url: signedUrl });

  } catch (error) {
    console.error("Convert error:", error);
    res.status(500).json({ error: error.message });
  } finally {
    try {
      if (fs.existsSync(localInput)) fs.unlinkSync(localInput);
      if (fs.existsSync(localOutput)) fs.unlinkSync(localOutput);
      fs.rmdirSync(tmpDir);
    } catch (e) {
      console.error("Cleanup error:", e);
    }
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`FrameSlate worker running on port ${PORT}`));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`FrameSlate worker running on port ${PORT}`));
