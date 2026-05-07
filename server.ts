import express from 'express';
import dotenv from 'dotenv';
import { strategyConversationHandler } from './api/strategy-conversation.js';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3002;

app.use(express.json());

// API routes
app.post('/api/strategy-conversation', strategyConversationHandler);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});