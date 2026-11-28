import formidable from 'formidable';
import fs from 'fs';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method not allowed' });
  }

  const webhookUrl = process.env.N8N_WEBHOOK_URL;
  if (!webhookUrl) {
    return res.status(500).json({ message: 'N8N_WEBHOOK_URL is missing in Vercel Environment Variables.' });
  }

  // Vercel only allows writing temporary uploads to /tmp
  const form = formidable({ multiples: true, uploadDir: '/tmp', keepExtensions: true });

  form.parse(req, async (err, fields, files) => {
    if (err) {
      return res.status(400).json({ message: 'File upload error: ' + err.message });
    }

    try {
      const forwardData = new FormData();
      const cleanFields = {};

      for (const [key, value] of Object.entries(fields)) {
        const val = Array.isArray(value) ? value[0] : value;
        cleanFields[key] = val;
        forwardData.append(key, val);
      }

      const numAdults = parseInt(cleanFields.numAdults, 10) || 1;
      const adultsList = [];

      for (let i = 1; i <= numAdults; i++) {
        adultsList.push({
          adultNumber: i,
          name: cleanFields[`adultName_${i}`] || '',
          idFileField: `adultId_${i}`
        });
      }

      const allInputsSummary = {
        bookingDate: cleanFields.bookingDate,
        email: cleanFields.email,
        numAdults: numAdults,
        numChildren: parseInt(cleanFields.numChildren, 10) || 0,
        rulesAccepted: cleanFields.rulesAccepted === 'on' || cleanFields.rulesAccepted === 'true',
        submittedAt: new Date().toISOString(),
        adults: adultsList
      };

      forwardData.append('allInputs', JSON.stringify(allInputsSummary));

      for (const [key, fileObj] of Object.entries(files)) {
        const file = Array.isArray(fileObj) ? fileObj[0] : fileObj;
        const fileBuffer = fs.readFileSync(file.filepath);
        const blob = new Blob([fileBuffer], { type: file.mimetype || 'application/octet-stream' });
        forwardData.append(key, blob, file.originalFilename || `${key}.bin`);
      }

      const n8nResponse = await fetch(webhookUrl, {
        method: 'POST',
        body: forwardData,
      });

      const contentType = n8nResponse.headers.get('content-type') || '';

      if (contentType.includes('application/pdf')) {
        const pdfBuffer = Buffer.from(await n8nResponse.arrayBuffer());
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="Zoo-Ticket.pdf"');
        return res.status(200).send(pdfBuffer);
      }

      // Safely read text first in case n8n returns a non-JSON error
      const responseText = await n8nResponse.text();
      try {
        const jsonResult = JSON.parse(responseText);
        return res.status(n8nResponse.status).json(jsonResult);
      } catch {
        return res.status(n8nResponse.status || 500).json({
          message: `n8n returned (${n8nResponse.status}): ${responseText.slice(0, 200)}`
        });
      }

    } catch (error) {
      return res.status(500).json({ message: 'Server error: ' + error.message });
    }
  });
}
