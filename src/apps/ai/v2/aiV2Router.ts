import { Router } from 'express';
import {
  handleCreateConversation,
  handleCreateTurn,
  handleListConversations,
  handleListTurns,
} from './aiV2Controller';

export const aiV2Router = Router();

aiV2Router.get('/conversations', handleListConversations);
aiV2Router.post('/conversations', handleCreateConversation);
aiV2Router.get('/conversations/:id/turns', handleListTurns);
aiV2Router.post('/conversations/:id/turns', handleCreateTurn);