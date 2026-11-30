const http = require('node:http');
const mongoose = require('mongoose');
const { WebSocketServer, WebSocket } = require('ws');
const MessageDao = require('../model/MessageDao');
const GameChatDao = require('../model/GameChatDao');
const GameDao = require('../model/GameDao');
const TableDao = require('../model/TableDao');
const UserDao = require('../model/UserDao');
const MessageEvents = require('./MessageEvents');

const FRONTEND_ORIGIN =
  process.env.FRONTEND_URL || 'http://localhost:5173';

function conversationKey(userA, userB) {
  return [userA.toString(), userB.toString()].sort().join(':');
}

function createMessageSockets(server, sessionMiddleware) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const conversations = new Map();
  const gameChats = new Map();
  const notificationClients = new Map();

  function rejectUpgrade(socket, statusCode, statusText) {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\n\r\n`,
    );
    socket.destroy();
  }

  function publishToConversation(userA, userB, event) {
    const key = conversationKey(userA, userB);
    const members = conversations.get(key);
    for (const client of members?.keys() || []) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(JSON.stringify(event));
        } catch (error) {
          console.error('Could not deliver a live message event:', error);
          client.terminate();
        }
      }
    }

    if (event.type === 'conversation-deleted') {
      if (members) {
        for (const client of members.keys()) {
          client.close(4001, 'Friendship ended');
        }
        conversations.delete(key);
      }
    }
  }

  function sendJson(client, event) {
    if (client.readyState !== WebSocket.OPEN) return;

    try {
      client.send(JSON.stringify(event));
    } catch (error) {
      console.error('Could not deliver a live chat event:', error);
      client.terminate();
    }
  }

  function publishToGameChat(gameId, event) {
    const members = gameChats.get(String(gameId));
    for (const client of members?.keys() || []) {
      sendJson(client, event);
    }
  }

  async function connectToGameChat(client, gameId, userId) {
    const game = await GameDao.findById(gameId);
    if (!game) {
      client.close(4404, 'Game not found');
      return;
    }

    const table = await TableDao.findById(game.TableId);
    const isSeated = table?.UserIds?.some(
      (id) => id.toString() === userId,
    );
    const isCurrentGame =
      table?.Status === 'In Progress' &&
      String(table.CurrentGameID) === String(game._id);

    if (!table || !isCurrentGame || !isSeated) {
      client.close(4403, 'Only players in this game can chat');
      return;
    }

    const user = await UserDao.findById(userId).select('username isBanned');
    if (!user || user.isBanned) {
      client.close(4403, 'This account cannot use game chat');
      return;
    }

    const key = String(game._id);
    const senderName = user.username.slice(0, 100);
    const members = gameChats.get(key) || new Map();
    members.set(client, { userId, senderName });
    gameChats.set(key, members);

    client.on('close', () => {
      members.delete(client);
      if (members.size === 0) gameChats.delete(key);
    });

    client.on('message', async (data) => {
      let payload;
      try {
        payload = JSON.parse(data.toString());
      } catch {
        sendJson(client, {
          type: 'chat-error',
          message: 'Send a valid chat message.',
        });
        return;
      }

      const content =
        payload?.type === 'send-message' && typeof payload.content === 'string'
          ? payload.content.trim()
          : '';
      if (!content || content.length > 500) {
        sendJson(client, {
          type: 'chat-error',
          message: 'Messages must be between 1 and 500 characters.',
        });
        return;
      }

      try {
        const currentTable = await TableDao.findById(game.TableId);
        const stillPlaying =
          currentTable?.Status === 'In Progress' &&
          String(currentTable.CurrentGameID) === key &&
          currentTable.UserIds?.some((id) => id.toString() === userId);
        if (!stillPlaying) {
          client.close(4403, 'Only players in this game can chat');
          return;
        }

        const savedMessage = await GameChatDao.createMessage(
          game._id,
          userId,
          senderName,
          content,
        );
        publishToGameChat(key, {
          type: 'game-chat-message',
          message: {
            id: String(savedMessage._id),
            senderId: String(savedMessage.senderId),
            senderName: savedMessage.senderName,
            content: savedMessage.content,
            createdAt: savedMessage.createdAt,
          },
        });
      } catch (error) {
        console.error('Could not save an in-game chat message:', error);
        sendJson(client, {
          type: 'chat-error',
          message: 'Your message could not be sent. Please try again.',
        });
      }
    });

    sendJson(client, { type: 'chat-ready' });

    try {
      const messages = await GameChatDao.listRecent(game._id);
      sendJson(client, {
        type: 'chat-history',
        messages: messages.map((message) => ({
          id: String(message._id),
          senderId: String(message.senderId),
          senderName: message.senderName,
          content: message.content,
          createdAt: message.createdAt,
        })),
      });
    } catch (error) {
      console.error('Could not load in-game chat history:', error);
      sendJson(client, {
        type: 'chat-error',
        message: 'Chat history could not be loaded.',
      });
    }
  }

  const unsubscribe = MessageEvents.subscribe((event) => {
    let notifiedUserId = null;
    if (event.type === 'message-created') {
      notifiedUserId = event.userB?.toString();
    } else if (
      event.type === 'friend-request-created' ||
      event.type === 'friend-request-updated'
    ) {
      notifiedUserId = event.userId?.toString();
    }
    if (notifiedUserId) {
      const clients = notificationClients.get(notifiedUserId);
      for (const client of clients?.keys() || []) {
        sendJson(client, { type: 'notifications-updated' });
      }
    }
    if (event.type === 'contact-created') {
      for (const clients of notificationClients.values()) {
        for (const client of clients.keys()) {
          sendJson(client, { type: 'notifications-updated' });
        }
      }
    }

    if (event.type === 'user-logged-out') {
      const loggedOutUserId = String(event.userId);
      for (const client of notificationClients.get(loggedOutUserId)?.keys() || []) {
        client.close(4002, 'Session ended');
      }
      notificationClients.delete(loggedOutUserId);
      for (const [key, members] of conversations) {
        for (const [client, userId] of members) {
          if (userId === loggedOutUserId) {
            client.close(4002, 'Session ended');
            members.delete(client);
          }
        }
        if (members.size === 0) {
          conversations.delete(key);
        }
      }

      for (const [key, members] of gameChats) {
        for (const [client, member] of members) {
          if (member.userId === loggedOutUserId) {
            client.close(4002, 'Session ended');
            members.delete(client);
          }
        }
        if (members.size === 0) gameChats.delete(key);
      }
      return;
    }

    publishToConversation(event.userA, event.userB, event);
  });

  server.on('upgrade', (request, socket, head) => {
    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    const isGameChat = url.pathname === '/ws/game-chat';
    const isNotifications = url.pathname === '/ws/notifications';
    if (!isGameChat && !isNotifications && url.pathname !== '/ws/messages') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    if (request.headers.origin !== FRONTEND_ORIGIN) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }

    const id = isNotifications
      ? null
      : url.searchParams.get(isGameChat ? 'gameId' : 'friendId');
    if (!isNotifications && !mongoose.Types.ObjectId.isValid(id)) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    const response = new http.ServerResponse(request);
    sessionMiddleware(request, response, async (sessionError) => {
      if (sessionError || !request.session?.userId) {
        rejectUpgrade(socket, 401, 'Unauthorized');
        return;
      }

      const userId = request.session.userId;
      if (isNotifications) {
        sockets.handleUpgrade(request, socket, head, (client) => {
          const key = String(userId);
          const clients = notificationClients.get(key) || new Map();
          clients.set(client, true);
          notificationClients.set(key, clients);
          sendJson(client, { type: 'notifications-ready' });
          client.on('close', () => {
            const current = notificationClients.get(key);
            current?.delete(client);
            if (current?.size === 0) {
              notificationClients.delete(key);
            }
          });
        });
        return;
      }

      if (isGameChat) {
        sockets.handleUpgrade(request, socket, head, (client) => {
          connectToGameChat(client, id, userId).catch((error) => {
            console.error('Could not establish game chat:', error);
            client.close(1011, 'Unable to join game chat');
          });
        });
        return;
      }

      try {
        await MessageDao.requireFriends(
          new mongoose.Types.ObjectId(userId),
          new mongoose.Types.ObjectId(id),
        );
      } catch {
        rejectUpgrade(socket, 403, 'Forbidden');
        return;
      }

      sockets.handleUpgrade(request, socket, head, (client) => {
        const key = conversationKey(userId, id);
        const members = conversations.get(key) || new Map();
        members.set(client, userId);
        conversations.set(key, members);

        client.on('close', () => {
          members.delete(client);
          if (members.size === 0) {
            conversations.delete(key);
          }
        });
      });
    });
  });

  return {
    close() {
      unsubscribe();
      for (const client of sockets.clients) {
        client.close(1001, 'Server shutting down');
      }
      gameChats.clear();
      sockets.close();
    },
  };
}

module.exports = createMessageSockets;
