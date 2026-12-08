import { Router } from 'express';
import { handleGetChatMessages, handleRenderChatPage } from './chatController';

export const chatPageRouter = Router();
export const chatApiRouter = Router();

// GET /chat および GET /chat/
chatPageRouter.get('/', handleRenderChatPage);

// GET /api/chat/messages
chatApiRouter.get('/messages', handleGetChatMessages);