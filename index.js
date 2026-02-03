import express from 'express';
import axios from 'axios';
import { initGoogleClients } from './services/googleClient.js';
import dotenv from 'dotenv';
import OpenAI from 'openai';

dotenv.config();

const app = express();
app.use(express.json());

// =======================
// Configuration
// =======================
const PORT = process.env.PORT || 7000;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const FIRECRAWL_API_KEY = process.env.FIRECRAWL_API_KEY;
const GOOGLE_SHEET_ID = process.env.GOOGLE_SHEET_ID;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET; // Optional: for webhook authentication

// Validate required environment variables
const requiredEnvVars = {
  OPENAI_API_KEY,
  FIRECRAWL_API_KEY,
  GOOGLE_SHEET_ID
};

Object.entries(requiredEnvVars).forEach(([key, value]) => {
  if (!value) {
    console.error(`❌ Missing required environment variable: ${key}`);
    process.exit(1);
  }
});

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: OPENAI_API_KEY
});

// =======================
// Google Sheets Column Headers
// =======================
const SHEET_HEADERS = [
  'Agent',
  'date',
  'For scheduling',
  'Hot leads',
  'sales person',
  'sales person email',
  'company',
  'company phone#',
  'phone#from email',
  'Phone from Website',
  'Numbers from AI 1',
  'Numbers from AI 2',
  'Numbers from AI 3',
  'lead first name',
  'lead last name',
  'lead email',
  'email reply',
  'phone 1',
  '#',
  'phone2',
  'address',
  'city',
  'state',
  'zip',
  'details',
  'Email Signature',
  'linkedin link',
  'status after the call',
  'status after the call',
  'number of calls spoken with the leads',
  '@dropdown',
  'number of calls spoken with the leads'
];

// =======================
// Google Services
// =======================
let googleClients = null;

async function initializeGoogleServices() {
  try {
    googleClients = await initGoogleClients();
    console.log('✓ Google Sheets client initialized');
    
    // Ensure sheet has headers
    await ensureSheetHeaders();
  } catch (error) {
    console.error('❌ Failed to initialize Google services:', error.message);
    throw error;
  }
}

// =======================
// Google Sheets Helpers
// =======================
async function ensureSheetHeaders() {
  const { sheets } = googleClients;
  
  try {
    // Check if first row has headers
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: GOOGLE_SHEET_ID,
       range: 'MCA Loan'
    });

    const existingHeaders = res.data.values?.[0] || [];
    
    // If no headers or headers don't match, set them
    if (existingHeaders.length === 0) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: GOOGLE_SHEET_ID,
          range: 'MCA Loan',
        valueInputOption: 'RAW',
        requestBody: {
          values: [SHEET_HEADERS]
        }
      });
      console.log('✓ Sheet headers initialized');
    }
  } catch (error) {
    console.error('❌ Error ensuring headers:', error.message);
  }
}

async function appendLeadToSheet(leadData) {
  const { sheets } = googleClients;
  
  try {
    // Convert leadData object to array based on SHEET_HEADERS order
    const rowArray = SHEET_HEADERS.map(header => {
      const value = leadData[header];
      return value !== undefined && value !== null ? value : '';
    });

    const response = await sheets.spreadsheets.values.append({
      spreadsheetId: GOOGLE_SHEET_ID,
      range: 'MCA Loan',  // just the sheet name
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
      requestBody: {
        values: [rowArray]
      }
    });
    
    // Extract the row number that was added
    const updatedRange = response.data.updates.updatedRange;
    const rowNumber = parseInt(updatedRange.match(/\d+$/)?.[0] || '0');
    
    console.log(`✅ Lead appended to sheet at row ${rowNumber}`);
    return rowNumber;
  } catch (error) {
    console.error('❌ Error appending to sheet:', error.message);
    throw error;
  }
}

// =======================
// Firecrawl Website Data Extraction
// =======================
async function extractDataFromWebsite(url) {
  if (!url) return null;

  try {
    // Ensure URL has protocol
    if (!url.startsWith('http')) {
      url = 'https://' + url;
    }

    console.log(`🔥 Scraping website with Firecrawl: ${url}`);
    
    const res = await axios.post(
      'https://api.firecrawl.dev/v1/scrape',
      {
        url: url,
        formats: ['markdown', 'html'],
        onlyMainContent: true,
        includeTags: ['contact', 'phone', 'tel', 'address', 'footer', 'header'],
        waitFor: 2000
      },
      {
        timeout: 30000,
        headers: {
          'Authorization': `Bearer ${FIRECRAWL_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );

    if (res.data?.success && res.data?.data) {
      const scrapedData = res.data.data;
      console.log(`✅ Firecrawl successfully scraped: ${url}`);
      
      // Extract phone numbers from markdown content
      const phoneRegex = /(\+?1?\s*\(?[0-9]{3}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4})/g;
      const markdown = scrapedData.markdown || '';
      const html = scrapedData.html || '';
      const combinedText = markdown + ' ' + html;
      
      const phoneMatches = combinedText.match(phoneRegex);
      const uniquePhones = phoneMatches 
        ? [...new Set(phoneMatches.map(p => p.trim()))]
        : [];

      console.log(`📞 Found ${uniquePhones.length} phone number(s) on website`);
      
      return {
        phones: uniquePhones,
        markdown: scrapedData.markdown,
        metadata: scrapedData.metadata,
        fullContent: combinedText.substring(0, 5000) // First 5000 chars for AI
      };
    }

    console.log(`⚠️ Firecrawl returned no data for ${url}`);
    return null;
  } catch (error) {
    console.error(`❌ Firecrawl error for ${url}:`, error.response?.data || error.message);
    return null;
  }
}

// =======================
// OpenAI Analysis - Transform Instantly Webhook to Sheet Format
// =======================
async function enrichLeadDataWithAI(instantlyWebhook, websiteData) {
  console.log("instantlyWebhook")
  console.log(instantlyWebhook)
  console.log('🤖 Enriching lead data with OpenAI...');

  // Extract the payload from Instantly webhook
  const payload = instantlyWebhook.payload || {};

  console.log("payload")
  console.log(payload)
  
  // Build comprehensive context from Instantly webhook
  const leadContext = {
    // Top-level fields
    id: instantlyWebhook.id,
    email: instantlyWebhook.email,
    first_name: instantlyWebhook.first_name,
    company_name: instantlyWebhook.company_name,
    company_domain: instantlyWebhook.company_domain,
    website: instantlyWebhook.website,
    phone: instantlyWebhook.phone,
    
    // Payload fields (rich data)
    firstName: payload.firstName,
    lastName: payload.last_name || payload.lastName,
    companyName: payload.companyName,
    jobTitle: payload.jobTitle,
    

    // reply text
     reply_text: instantlyWebhook.reply_text || payload.reply_text || '',
    reply_text_snippet: instantlyWebhook.reply_text_snippet || payload.reply_text_snippet || '',

    // Contact info
    phone_number: payload.phone,
    additional_phone_numbers: payload.additional_phone_numbers,
    email_address: payload.email,
    processed_email: payload.processed_email,
    additional_email_addresses: payload.additional_email_addresses,
    
    // Location
    city: payload.city,
    state_code: payload.state_code,
    zip_code: payload.zip_code,
    address_line1: payload.address_line1,
    address_line2: payload.address_line2,
    formatted_address: payload.formatted_address,
    
    // Business info
    domain: payload.domain,
    website_url: payload.website,
    num_employees: payload.num_employees,
    years_in_business: payload.years_in_business,
    primary_category_name: payload.primary_category_name,
    bbb_rating: payload.bbb_rating,
    bbb_id: payload.bbb_id,
    bbb_business_id: payload.bbb_business_id,
    is_out_of_business: payload.is_out_of_business,
    
    // Campaign data
    campaign_id: instantlyWebhook.campaign,
    status: instantlyWebhook.status,
    email_open_count: instantlyWebhook.email_open_count,
    email_reply_count: instantlyWebhook.email_reply_count,
    timestamp_created: instantlyWebhook.timestamp_created,
    timestamp_last_contact: instantlyWebhook.timestamp_last_contact
  };


 console.log(leadContext)
  const prompt = `You are a lead enrichment AI. Transform the Instantly.ai webhook data into a structured Google Sheets row format.

INSTANTLY WEBHOOK DATA (Source):
${JSON.stringify(leadContext, null, 2)}

WEBSITE DATA (from Firecrawl):
${websiteData ? `
Phone Numbers Found: ${JSON.stringify(websiteData.phones, null, 2)}
Website Content Preview: ${websiteData.fullContent}
Website Metadata: ${JSON.stringify(websiteData.metadata, null, 2)}
` : 'No website data available'}

REQUIRED SHEET FORMAT (exact column names):
${JSON.stringify(SHEET_HEADERS, null, 2)}

TASK:
Map the Instantly webhook data to the Google Sheets format following these rules:

1. PRIMARY CONTACT INFO:
   - "company" → use companyName or company_name
   - "lead first name" → firstName from webhook
   - "lead last name" → last_name or lastName from webhook
   - "lead email" → email from webhook
   - "date" → current date in format MM/DD/YYYY

2. PHONE NUMBERS (distribute intelligently across columns):
   - "company phone#" → primary phone from webhook (top-level "phone" field)
   - "phone#from email" → extract from email signature if available
   - "Phone from Website" → first phone from Firecrawl results
   - "Numbers from AI 1" → first additional phone from webhook additional_phone_numbers
   - "Numbers from AI 2" → second additional phone from webhook additional_phone_numbers
   - "Numbers from AI 3" → third additional phone or remaining Firecrawl phones
   - "phone 1" → duplicate of company phone# (if needed)
   - "phone2" → duplicate of Numbers from AI 1 (if needed)

3. LOCATION INFO:
   - "address" → formatted_address from webhook
   - "city" → city from webhook
   - "state" → state_code from webhook
   - "zip" → zip_code from webhook

4. BUSINESS DETAILS:
   - "details" → combine: jobTitle, years_in_business, primary_category_name, bbb_rating, num_employees, bbb_id
     Format example: "Owner | 5 years | Medical Transportation | A+ BBB | 0 employees"

5. STATUS & ENGAGEMENT:
   - "email reply" → email reply from the reply_text field in webhook data

6. OTHER FIELDS:
   - "linkedin link" → leave empty (not in webhook data)
   - "Email Signature" → leave empty
   - "Agent" → leave empty (to be filled manually)
   - "sales person" → leave empty
   - "sales person email" → leave empty
   - "For scheduling" → leave empty
   - "Hot leads" → leave empty
   - "number of calls spoken with the leads" → leave empty
   - "@dropdown" → leave empty
   - "#" → leave empty

7. FORMATTING RULES:
   - Format ALL phone numbers as: (XXX) XXX-XXXX
   - Current date: ${new Date().toLocaleDateString('en-US')}
   - If phone is already formatted (like "(216) 307-9654"), keep it as is
   - Clean up addresses (remove leading/trailing commas)

CRITICAL RULES:
- NEVER invent information - only use data from webhook or website
- Use empty string ("") for fields with no data
- Return ONLY valid JSON
- Use EXACT column names from SHEET_HEADERS array
- Prioritize webhook data over website data (more reliable)
- Parse additional_phone_numbers if it's a comma-separated string

Return a JSON object with this structure:
{
  "enrichedLead": {
    "Agent": "",
    "date": "MM/DD/YYYY",
    "company": "Smith's Medical Transportation Inc",
    "company phone#": "(216) 307-9654",
    "lead first name": "Charae",
    "lead last name": "Smith",
    "lead email": "zaviongroup1@gmail.com",
    ...all other fields from SHEET_HEADERS...
  }
}`;

  try {
    const response = await openai.chat.completions.create({
      model: 'gpt-4-turbo',
      messages: [
        {
          role: 'system',
          content: 'You are a precise data transformation AI specialized in lead enrichment. Map Instantly.ai webhook data to Google Sheets format accurately. Return only valid JSON responses.'
        },
        {
          role: 'user',
          content: prompt
        }
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' }
    });

    const result = JSON.parse(response.choices[0].message.content);
    console.log('✅ OpenAI enrichment complete');
    // console.log('📝 Reasoning:', result.reasoning);
    
    return result.enrichedLead;
  } catch (error) {
    console.error('❌ OpenAI error:', error.message);
    throw error;
  }
}

// =======================
// Main Lead Processing Function
// =======================
async function processInstantlyWebhook(webhookData) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Processing New Lead from Instantly Webhook`);
  console.log('='.repeat(60));

  // Extract email for identification
  const leadEmail = webhookData.email;
  
  if (!leadEmail || !leadEmail.includes('@')) {
    throw new Error('Invalid lead data: no valid email found');
  }

  console.log(`📧 Lead Email: ${leadEmail}`);
  console.log(`👤 Name: ${webhookData.first_name || webhookData.payload?.firstName} ${webhookData.payload?.last_name || ''}`);
  console.log(`🏢 Company: ${webhookData.company_name || 'N/A'}`);
  console.log(`📞 Phone: ${webhookData.phone || 'N/A'}`);
  console.log(`🌐 Website: ${webhookData.website || 'N/A'}`);
  console.log(`📊 Status: ${webhookData.status || 'N/A'}`);
  console.log(`📬 Opens: ${webhookData.email_open_count || 0} | Replies: ${webhookData.email_reply_count || 0}`);

  // Step 1: Extract website URL for scraping
  let websiteData = null;
  
  let websiteUrl = webhookData.website || 
                   webhookData.payload?.website || 
                   webhookData.company_domain ||
                   webhookData.payload?.domain;
  
  if (websiteUrl) {
    websiteUrl = websiteUrl.trim();
    
    // Skip social media URLs and email addresses
    const skipDomains = ['facebook.com', 'linkedin.com', 'instagram.com', 'twitter.com', 'x.com', '@'];
    const shouldSkip = skipDomains.some(domain => websiteUrl.includes(domain));
    
    if (shouldSkip) {
      console.log(`⏭️ Skipping invalid URL: ${websiteUrl}`);
    } else {
      console.log(`🔍 Website URL found: ${websiteUrl}`);
      websiteData = await extractDataFromWebsite(websiteUrl);
      
      // Small delay after Firecrawl
      await new Promise(r => setTimeout(r, 1000));
    }
  } else {
    console.log('⚠️ No website URL found in webhook data');
  }

  // Step 2: Enrich data with OpenAI
  const enrichedLead = await enrichLeadDataWithAI(webhookData, websiteData);

  // Step 3: Append to Google Sheet
  const rowNumber = await appendLeadToSheet(enrichedLead);
  
  console.log(`✅ Lead successfully encoded to Google Sheet at row ${rowNumber}`);
  
  return {
    success: true,
    rowNumber,
    leadEmail,
    companyName: webhookData.company_name,
    enrichedData: enrichedLead
  };
}


app.post('/workflow/:campaign_id', async (req, res) => { const { campaign_id } = req.params;

try { // Validate webhook data if (!req.body || Object.keys(req.body).length === 0) { console.error('❌ Empty webhook payload'); return res.status(400).json({ success: false, error: 'Bad Request: Empty payload' }); }

console.log('📦 Webhook Payload Preview:');
console.log(`   Email: ${req.body.email}`);
console.log(`   Company: ${req.body.company_name}`);
console.log(`   Campaign ID: ${req.body.campaign}`);
console.log(`   Status: ${req.body.status}`);
console.log(req.body)

// Process the lead
const result = await processInstantlyWebhook(req.body);

// Send success response
res.status(200).json({
  success: true,
  message: 'Lead successfully processed and encoded to Google Sheet',
  campaign_id,
  rowNumber: result.rowNumber,
  leadEmail: result.leadEmail,
  companyName: result.companyName,
  timestamp: new Date().toISOString()
});

} catch (error) { console.error('❌ Error processing webhook:', error.message); console.error(error.stack);

// Send error response
res.status(500).json({
  success: false,
  error: error.message,
  campaign_id,
  timestamp: new Date().toISOString()
});

} });
// =======================
// Webhook Endpoint
// =======================
// app.post('/replies/:campaign_id', async (req, res) => {
//   const { campaign_id } = req.params;
  
//   console.log(`\n${'🎯'.repeat(30)}`);
//   console.log(`📥 Instantly Webhook received for campaign: ${campaign_id}`);
//   console.log(`${'🎯'.repeat(30)}\n`);

//   try {
//     // Optional: Verify webhook secret for security
//     if (WEBHOOK_SECRET) {
//       const providedSecret = req.headers['x-webhook-secret'] || req.headers['authorization'];
//       if (providedSecret !== WEBHOOK_SECRET && providedSecret !== `Bearer ${WEBHOOK_SECRET}`) {
//         console.error('❌ Invalid webhook secret');
//         return res.status(401).json({ 
//           success: false, 
//           error: 'Unauthorized: Invalid webhook secret' 
//         });
//       }
//     }

//     // Validate webhook data
//     if (!req.body || Object.keys(req.body).length === 0) {
//       console.error('❌ Empty webhook payload');
//       return res.status(400).json({ 
//         success: false, 
//         error: 'Bad Request: Empty payload' 
//       });
//     }

//     console.log('📦 Webhook Payload Preview:');
//     console.log(`   Email: ${req.body.email}`);
//     console.log(`   Company: ${req.body.company_name}`);
//     console.log(`   Campaign ID: ${req.body.campaign}`);
//     console.log(`   Status: ${req.body.status}`);

//     // Process the lead
//     const result = await processInstantlyWebhook(req.body);

//     // Send success response
//     res.status(200).json({
//       success: true,
//       message: 'Lead successfully processed and encoded to Google Sheet',
//       campaign_id,
//       rowNumber: result.rowNumber,
//       leadEmail: result.leadEmail,
//       companyName: result.companyName,
//       timestamp: new Date().toISOString()
//     });

//   } catch (error) {
//     console.error('❌ Error processing webhook:', error.message);
//     console.error(error.stack);

//     // Send error response
//     res.status(500).json({
//       success: false,
//       error: error.message,
//       campaign_id,
//       timestamp: new Date().toISOString()
//     });
//   }
// });

// =======================
// Health Check Endpoint
// =======================
app.get('/health', (req, res) => {
  res.json({ 
    status: 'ok',
    service: 'Instantly Webhook Lead Encoder',
    version: '2.0',
    features: [
      'Instantly.ai Webhook Integration', 
      'OpenAI Enrichment', 
      'Firecrawl Scraping',
      'Auto Google Sheets Encoding'
    ],
    endpoints: {
      webhook: 'POST /replies/:campaign_id',
      health: 'GET /health',
      test: 'POST /test'
    },
    timestamp: new Date().toISOString()
  });
});

// =======================
// Test Endpoint (for development)
// =======================
app.post('/test', async (req, res) => {
  console.log('\n🧪 Test endpoint called');
  
  // Sample Instantly webhook data matching the actual format
  const sampleWebhookData = {
    "id": "019bc708-d79a-759e-aeef-db226a3254c4",
    "timestamp_created": "2026-01-16T13:40:04.128Z",
    "timestamp_updated": "2026-01-16T13:40:04.128Z",
    "status": 3,
    "email_open_count": 0,
    "email_reply_count": 0,
    "company_domain": "smithstransportation.com",
    "campaign": "3764b85e-240f-431c-ae70-0fdaa3998e98",
    "email": "zaviongroup1@gmail.com",
    "website": "https://www.smithstransportation.com",
    "first_name": "Charae",
    "company_name": "Smith's Medical Transportation Inc",
    "phone": "(216) 307-9654",
    "payload": {
      "firstName": "Charae",
      "last_name": "Smith",
      "companyName": "Smith's Medical Transportation Inc",
      "website": "https://www.smithstransportation.com",
      "phone": "(216) 307-9654",
      "city": "Cleveland",
      "email": "zaviongroup1@gmail.com",
      "domain": "smithstransportation.com",
      "jobTitle": "Owner",
      "zip_code": "44120-2970",
      "state_code": "OH",
      "bbb_rating": "A+",
      "formatted_address": ", Cleveland, OH 44120-2970",
      "years_in_business": "5",
      "num_employees": "0",
      "primary_category_name": "Medical Transportation",
      "additional_phone_numbers": "",
      "additional_email_addresses": ""
    },
    "timestamp_last_contact": "2026-01-31T18:09:52.441Z"
  };

  try {
    const result = await processInstantlyWebhook(req.body || sampleWebhookData);
    res.status(200).json({
      success: true,
      message: 'Test lead processed successfully',
      result
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// =======================
// Error Handling Middleware
// =======================
app.use((err, req, res, next) => {
  console.error('💥 Unhandled error:', err);
  res.status(500).json({
    success: false,
    error: 'Internal server error',
    message: err.message
  });
});

// =======================
// Server Startup
// =======================
async function startServer() {
  try {
    await initializeGoogleServices();
    
    app.listen(PORT, () => {
      console.log(`\n${'='.repeat(60)}`);
      console.log('🚀 Instantly Webhook Lead Encoder Server Running');
      console.log(`📍 Port: ${PORT}`);
      console.log(`🎯 Webhook URL: http://localhost:${PORT}/replies/:campaign_id`);
      console.log(`🏥 Health Check: http://localhost:${PORT}/health`);
      console.log(`🧪 Test Endpoint: http://localhost:${PORT}/test`);
      console.log('='.repeat(60));
      console.log('\n💡 Ready to receive Instantly webhooks and encode to Google Sheets\n');
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error.message);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('\n👋 SIGTERM received, shutting down gracefully...');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('\n👋 SIGINT received, shutting down gracefully...');
  process.exit(0);
});

startServer();