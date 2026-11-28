import formidable from "formidable";
import fs from "fs";

export const config = {
  api: {
    bodyParser: false
  }
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ approved: false, message: "Method Not Allowed" });
  }

  const webhookUrl = process.env.N8N_WEBHOOK_URL;
  if (!webhookUrl) {
    return res.status(500).json({
      approved: false,
      message: "Server error: N8N_WEBHOOK_URL environment variable is not set."
    });
  }

  try {
    const form = formidable({
      multiples: true,
      maxFileSize: 10 * 1024 * 1024
    });

    const [fields, files] = await form.parse(req);

    const getVal = (key) => (Array.isArray(fields[key]) ? fields[key][0] : fields[key] || "");
    const getFile = (key) => (Array.isArray(files[key]) ? files[key][0] : files[key]);

    const bookingDate = getVal("bookingDate");
    const email = getVal("email");
    const numAdults = parseInt(getVal("numAdults") || "1", 10);
    const numChildren = parseInt(getVal("numChildren") || "0", 10);
    const totalAmount = parseFloat(getVal("totalAmount") || String(numAdults * 100));
    const paymentMethod = getVal("paymentMethod") || "UPI_QR";
    const paymentReference = getVal("paymentReference").trim();
    const paymentStatus = getVal("paymentStatus") || "UNPAID";
    const isDevSkip = paymentStatus === "DEV_SKIPPED";

    if (!bookingDate || !email) {
      return res.status(400).json({
        approved: false,
        message: "Booking date and email address are required."
      });
    }

    // Block processing if payment is neither completed nor skipped via Dev option
    if (!isDevSkip && (paymentStatus !== "PAID" || !paymentReference)) {
      return res.status(402).json({
        approved: false,
        message: "Payment is required before processing your booking."
      });
    }

    const n8nForm = new FormData();
    n8nForm.append("bookingDate", bookingDate);
    n8nForm.append("email", email);
    n8nForm.append("numAdults", String(numAdults));
    n8nForm.append("numChildren", String(numChildren));
    n8nForm.append("totalAmount", String(isDevSkip ? 0 : totalAmount));
    n8nForm.append("currency", "INR");
    n8nForm.append("paymentMethod", paymentMethod);
    n8nForm.append("paymentReference", paymentReference);
    n8nForm.append("paymentStatus", paymentStatus);
    n8nForm.append("rulesAccepted", getVal("rulesAccepted"));

    const adultsSummary = [];

    for (let i = 1; i <= numAdults; i++) {
      const name = getVal(`adultName_${i}`);
      const idFile = getFile(`adultId_${i}`);

      if (!name || !idFile) {
        return res.status(400).json({
          approved: false,
          message: `Adult ${i} requires both a full name and a valid ID document.`
        });
      }

      n8nForm.append(`adultName_${i}`, name);
      adultsSummary.push({
        adultNumber: i,
        name,
        idFileField: `adultId_${i}`
      });

      const buffer = fs.readFileSync(idFile.filepath);
      const blob = new Blob([buffer], {
        type: idFile.mimetype || "application/octet-stream"
      });
      n8nForm.append(`adultId_${i}`, blob, idFile.originalFilename || `adult_${i}_id`);
    }

    const allInputs = {
      bookingDate,
      email,
      numAdults,
      numChildren,
      pricing: {
        adultUnitPrice: 100,
        childUnitPrice: 0,
        totalAmount: isDevSkip ? 0 : totalAmount,
        currency: "INR",
        paymentMethod,
        paymentReference,
        paymentStatus
      },
      rulesAccepted: true,
      submittedAt: new Date().toISOString(),
      adults: adultsSummary
    };

    n8nForm.append("allInputs", JSON.stringify(allInputs));

    const n8nResponse = await fetch(webhookUrl, {
      method: "POST",
      body: n8nForm
    });

    const contentType = n8nResponse.headers.get("content-type") || "";

    if (!n8nResponse.ok) {
      const errText = await n8nResponse.text();
      return res.status(n8nResponse.status).json({
        approved: false,
        message: `Workflow error: ${errText || n8nResponse.statusText}`
      });
    }

    if (contentType.includes("application/pdf") || contentType.startsWith("image/")) {
      const arrayBuffer = await n8nResponse.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      res.setHeader("Content-Type", contentType);
      return res.status(200).send(buffer);
    }

    const data = await n8nResponse.json();
    return res.status(200).json(data);
  } catch (err) {
    console.error("Booking API error:", err);
    return res.status(500).json({
      approved: false,
      message: "Internal server error: " + err.message
    });
  }
}
