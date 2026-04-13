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

// Health check
app.get("/health", (req, res) => res.json({ status: "ok" }));

// Merge tracks endpoint
app.post("/merge", async (req, res) => {
  // Auth check
  const key = req.headers["x-internal-key"];
  if (key !== process.env.INTERNAL_API_KEY) {
    return res.status(401).json({ error: "Non autorisé" });
  }

  const { keys, userId } = req.body;
  if (!keys || !Array.isArray(keys) || keys.length < 2) {
    return res.status(400).json({ error: "Au moins 2 fichiers requis" });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "frameslate-"));
  const localFiles = [];

  try {
    console.log(`Merging ${keys.length} tracks for user ${userId}`);

    // 1. Télécharger chaque fichier depuis R2
    for (let i = 0; i < keys.length; i++) {
      const r2Key = keys[i];
      const localPath = path.join(tmpDir, `track_${i}${path.extname(r2Key) || ".wav"}`);

      console.log(`Downloading track ${i + 1}/${keys.length}: ${r2Key}`);

      const command = new GetObjectCommand({
        Bucket: process.env.CLOUDFLARE_R2_BUCKET,
        Key: r2Key,
      });

      const response = await s3.send(command);
      const writeStream = fs.createWriteStream(localPath);
      await pipeline(response.Body, writeStream);
      localFiles.push(localPath);
      console.log(`Track ${i + 1} downloaded: ${localPath}`);
    }

    // 2. Fusionner avec FFmpeg en multicanal
    const outputPath = path.join(tmpDir, "merged.wav");
    console.log("Merging tracks with FFmpeg...");

    await new Promise((resolve, reject) => {
      const cmd = ffmpeg();

      // Ajouter chaque piste comme input
      localFiles.forEach(f => cmd.input(f));

      // Construire le filtre amerge pour fusion multicanal
      const filterInputs = localFiles.map((_, i) => `[${i}:a]`).join("");
      const mergeFilter = `${filterInputs}amerge=inputs=${localFiles.length}[aout]`;

      cmd
        .complexFilter(mergeFilter, "aout")
        .audioChannels(localFiles.length)
        .audioFrequency(44100)
        .audioCodec("pcm_s16le")
        .format("wav")
        .output(outputPath)
        .on("start", cmd => console.log("FFmpeg started:", cmd))
        .on("progress", p => console.log(`FFmpeg progress: ${Math.round(p.percent || 0)}%`))
        .on("end", resolve)
        .on("error", reject)
        .run();
    });

    console.log("Merge complete, uploading to R2...");

    // 3. Uploader le fichier fusionné vers R2
    const mergedKey = `${userId}/${Date.now()}-merged.wav`;
    const fileBuffer = fs.readFileSync(outputPath);

    await s3.send(new PutObjectCommand({
      Bucket: process.env.CLOUDFLARE_R2_BUCKET,
      Key: mergedKey,
      Body: fileBuffer,
      ContentType: "audio/wav",
    }));

    // 4. Générer une presigned GET URL pour AssemblyAI
    const getCommand = new GetObjectCommand({
      Bucket: process.env.CLOUDFLARE_R2_BUCKET,
      Key: mergedKey,
    });
    const mergedUrl = await getSignedUrl(s3, getCommand, { expiresIn: 7200 });

    console.log(`Merge done. Key: ${mergedKey}`);

    res.json({
      mergedKey,
      mergedUrl,
      channels: localFiles.length,
    });

  } catch (error) {
    console.error("Merge error:", error);
    res.status(500).json({ error: error.message });
  } finally {
    // Nettoyage des fichiers temporaires
    try {
      localFiles.forEach(f => fs.existsSync(f) && fs.unlinkSync(f));
      const outputPath = path.join(tmpDir, "merged.wav");
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      fs.rmdirSync(tmpDir);
    } catch (e) {
      console.error("Cleanup error:", e);
    }
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`FrameSlate worker running on port ${PORT}`));
