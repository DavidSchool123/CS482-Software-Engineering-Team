
const http = require('node:http');
const { WebSocket } = require('ws');

jest.mock('../model/MessageDao', () => ({
  requireFriends: jest.fn(),
}));
jest.mock('../model/GameChatDao', () => ({
  createMessage: jest.fn(),
  listRecent: jest.fn(),
}));
jest.mock('../model/GameDao', () => ({
  findById: jest.fn(),
}));
jest.mock('../model/TableDao', () => ({
  findById: jest.fn(),
}));
jest.mock('../model/UserDao', () => ({
  findById: jest.fn(),
}));

const MessageDao = require('../model/MessageDao');
const GameChatDao = require('../model/GameChatDao');
const GameDao = require('../model/GameDao');
const TableDao = require('../model/TableDao');
const UserDao = require('../model/UserDao');
const MessageEvents = require('../service/MessageEvents');
const createMessageSockets = require('../service/MessageSockets');

const USER_A = '507f1f77bcf86cd799439011';
const USER_B = '507f191e810c19729de860ea';
const GAME_ID = '507f1f77bcf86cd799439012';
const TABLE_ID = '507f1f77bcf86cd799439013';
const ORIGIN = process.env.FRONTEND_URL || 'http://localhost:5173';

describe('MessageSockets', () => {
  let server;
  let messageSockets;
  let baseUrl;
  let clients;

  beforeEach(async () => {
    jest.clearAllMocks();
    clients = [];

    MessageDao.requireFriends.mockResolvedValue(true);
    GameDao.findById.mockResolvedValue({
      _id: GAME_ID,
      TableId: TABLE_ID,
      Players: [{ PlayerId: USER_A }, { PlayerId: USER_B }],
    });
    TableDao.findById.mockResolvedValue({
      _id: TABLE_ID,
      Status: 'In Progress',
      CurrentGameID: GAME_ID,
      UserIds: [USER_A, USER_B],
    });
    UserDao.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ username: 'Alice', isBanned: false }),
    });
    GameChatDao.listRecent.mockResolvedValue([]);
    GameChatDao.createMessage.mockResolvedValue({
      _id: '507f191e810c19729de860ec',
      senderId: USER_A,
      senderName: 'Alice',
      content: 'Hello at the table',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });

    server = http.createServer();

    const sessionMiddleware = (req, res, next) => {
      const userId = req.headers['x-test-user-id'];

      if (userId) {
        req.session = { userId };
      }

      next();
    };

    messageSockets = createMessageSockets(
      server,
      sessionMiddleware
    );

    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });

    const { port } = server.address();
    baseUrl = `ws://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    for (const client of clients) {
      if (client.readyState !== WebSocket.CLOSED) {
        client.terminate();
      }
    }

    messageSockets.close();

    await new Promise((resolve) => {
      server.close(resolve);
    });
  });

  function connect({
    userId = USER_A,
    friendId = USER_B,
    gameId = GAME_ID,
    origin = ORIGIN,
    path = '/ws/messages',
  } = {}) {
    const query = path === '/ws/game-chat'
      ? `gameId=${gameId}`
      : `friendId=${friendId}`;
    const client = new WebSocket(
      `${baseUrl}${path}?${query}`,
      {
        headers: {
          Origin: origin,
          ...(userId ? { 'x-test-user-id': userId } : {}),
        },
      }
    );

    clients.push(client);
    return client;
  }

  function waitForOpen(client) {
    return new Promise((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });
  }

  function waitForRejection(client) {
    return new Promise((resolve, reject) => {
      client.once('unexpected-response', (req, res) => {
        const status = res.statusCode;
        res.resume();
        resolve(status);
      });

      client.once('open', () => {
        reject(new Error('Connection was unexpectedly accepted'));
      });

      client.once('error', reject);
    });
  }

  function waitForMessage(client) {
    return new Promise((resolve, reject) => {
      client.once('message', (data) => {
        resolve(JSON.parse(data.toString()));
      });

      client.once('error', reject);
    });
  }

  function waitForEvent(client, type) {
    return new Promise((resolve, reject) => {
      function cleanup() {
        client.off('message', onMessage);
        client.off('error', onError);
      }

      function onMessage(data) {
        const event = JSON.parse(data.toString());
        if (event.type !== type) return;
        cleanup();
        resolve(event);
      }

      function onError(error) {
        cleanup();
        reject(error);
      }

      client.on('message', onMessage);
      client.on('error', onError);
    });
  }

  function waitForClose(client) {
    return new Promise((resolve) => {
      client.once('close', (code, reason) => {
        resolve({
          code,
          reason: reason.toString(),
        });
      });
    });
  }

  test('rejects connections to the wrong path', async () => {
    const client = connect({ path: '/ws/invalid' });

    await expect(waitForRejection(client)).resolves.toBe(404);

    expect(MessageDao.requireFriends).not.toHaveBeenCalled();
  });

  test('rejects connections from an unauthorized origin', async () => {
    const client = connect({
      origin: 'http://unauthorized.example',
    });

    await expect(waitForRejection(client)).resolves.toBe(403);

    expect(MessageDao.requireFriends).not.toHaveBeenCalled();
  });

  test('rejects invalid friend IDs', async () => {
    const client = connect({ friendId: 'invalid-id' });

    await expect(waitForRejection(client)).resolves.toBe(400);

    expect(MessageDao.requireFriends).not.toHaveBeenCalled();
  });

  test('rejects unauthenticated connections', async () => {
    const client = connect({ userId: null });

    await expect(waitForRejection(client)).resolves.toBe(401);

    expect(MessageDao.requireFriends).not.toHaveBeenCalled();
  });

  test('rejects connections when users are not friends', async () => {
    MessageDao.requireFriends.mockRejectedValue(
      new Error('Users are not friends')
    );

    const client = connect();

    await expect(waitForRejection(client)).resolves.toBe(403);

    expect(MessageDao.requireFriends).toHaveBeenCalledTimes(1);
  });

  test('allows authenticated friends to connect', async () => {
    const client = connect();

    await waitForOpen(client);

    expect(client.readyState).toBe(WebSocket.OPEN);

    expect(MessageDao.requireFriends).toHaveBeenCalledWith(
      expect.objectContaining({
        toString: expect.any(Function),
      }),
      expect.objectContaining({
        toString: expect.any(Function),
      })
    );

    const [userId, friendId] =
      MessageDao.requireFriends.mock.calls[0];

    expect(userId.toString()).toBe(USER_A);
    expect(friendId.toString()).toBe(USER_B);
  });

  test('delivers messages to connected conversation members', async () => {
    const client = connect();

    await waitForOpen(client);

    const received = waitForMessage(client);

    const event = {
      type: 'message-created',
      userA: USER_A,
      userB: USER_B,
      message: {
        text: 'Hello!',
      },
    };

    MessageEvents.publish(event);

    await expect(received).resolves.toEqual(event);
  });

  test('closes the conversation when friendship ends', async () => {
    const client = connect();

    await waitForOpen(client);

    const received = waitForMessage(client);
    const closed = waitForClose(client);

    const event = {
      type: 'conversation-deleted',
      userA: USER_A,
      userB: USER_B,
    };

    MessageEvents.publish(event);

    await expect(received).resolves.toEqual(event);

    await expect(closed).resolves.toEqual({
      code: 4001,
      reason: 'Friendship ended',
    });
  });

  test('closes a user connection when they log out', async () => {
    const client = connect();
    const gameChatClient = connect({ path: '/ws/game-chat', userId: USER_A });
    const gameChatReady = waitForEvent(gameChatClient, 'chat-ready');
    const gameChatHistory = waitForEvent(gameChatClient, 'chat-history');

    await Promise.all([waitForOpen(client), waitForOpen(gameChatClient)]);
    await expect(gameChatReady).resolves.toEqual({ type: 'chat-ready' });
    await expect(gameChatHistory).resolves.toEqual({ type: 'chat-history', messages: [] });

    const closed = waitForClose(client);
    const gameChatClosed = waitForClose(gameChatClient);

    MessageEvents.publish({
      type: 'user-logged-out',
      userId: USER_A,
    });

    await expect(closed).resolves.toEqual({
      code: 4002,
      reason: 'Session ended',
    });
    await expect(gameChatClosed).resolves.toEqual({
      code: 4002,
      reason: 'Session ended',
    });
  });

  test('closes active connections during server shutdown', async () => {
    const client = connect();

    await waitForOpen(client);

    const closed = waitForClose(client);

    messageSockets.close();

    await expect(closed).resolves.toEqual({
      code: 1001,
      reason: 'Server shutting down',
    });
  });

  test('persists and broadcasts game chat instantly to players in the game', async () => {
    const alice = connect({ path: '/ws/game-chat', userId: USER_A });
    const bob = connect({ path: '/ws/game-chat', userId: USER_B });
    const aliceReady = waitForEvent(alice, 'chat-ready');
    const bobReady = waitForEvent(bob, 'chat-ready');
    const aliceHistory = waitForEvent(alice, 'chat-history');
    const bobHistory = waitForEvent(bob, 'chat-history');

    await Promise.all([waitForOpen(alice), waitForOpen(bob)]);
    await expect(aliceReady).resolves.toEqual({ type: 'chat-ready' });
    await expect(bobReady).resolves.toEqual({ type: 'chat-ready' });
    await expect(aliceHistory).resolves.toEqual({
      type: 'chat-history',
      messages: [],
    });
    await expect(bobHistory).resolves.toEqual({
      type: 'chat-history',
      messages: [],
    });

    const aliceMessage = waitForMessage(alice);
    const bobMessage = waitForMessage(bob);
    alice.send(JSON.stringify({
      type: 'send-message',
      content: '  Hello at the table  ',
    }));

    const expected = {
      type: 'game-chat-message',
      message: {
        id: '507f191e810c19729de860ec',
        senderId: USER_A,
        senderName: 'Alice',
        content: 'Hello at the table',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    await expect(aliceMessage).resolves.toEqual(expected);
    await expect(bobMessage).resolves.toEqual(expected);
    expect(GameChatDao.createMessage).toHaveBeenCalledWith(
      GAME_ID,
      USER_A,
      'Alice',
      'Hello at the table',
    );
  });

  test('makes chat ready before loading message history finishes', async () => {
    let finishHistoryLoad;
    GameChatDao.createMessage.mockResolvedValueOnce({
      _id: '507f191e810c19729de860ec',
      senderId: USER_A,
      senderName: 'Alice',
      content: 'Chat is available',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    GameChatDao.listRecent.mockReturnValue(
      new Promise((resolve) => {
        finishHistoryLoad = resolve;
      }),
    );
    const client = connect({ path: '/ws/game-chat', userId: USER_A });
    const ready = waitForMessage(client);

    await waitForOpen(client);
    await expect(ready).resolves.toEqual({ type: 'chat-ready' });

    const liveMessage = waitForMessage(client);
    client.send(JSON.stringify({
      type: 'send-message',
      content: 'Chat is available',
    }));
    await expect(liveMessage).resolves.toMatchObject({
      type: 'game-chat-message',
      message: { content: 'Chat is available' },
    });
    expect(GameChatDao.createMessage).toHaveBeenCalledWith(
      GAME_ID,
      USER_A,
      'Alice',
      'Chat is available',
    );

    const history = waitForMessage(client);
    finishHistoryLoad([]);
    await expect(history).resolves.toEqual({
      type: 'chat-history',
      messages: [],
    });
  });

  test('rejects chat connections for users who are not seated at the table', async () => {
    TableDao.findById.mockResolvedValue({
      _id: TABLE_ID,
      Status: 'In Progress',
      CurrentGameID: GAME_ID,
      UserIds: [USER_B],
    });

    const client = connect({ path: '/ws/game-chat', userId: USER_A });
    const closed = waitForClose(client);
    await waitForOpen(client);

    await expect(closed).resolves.toEqual({
      code: 4403,
      reason: 'Only players in this game can chat',
    });
    expect(GameChatDao.listRecent).not.toHaveBeenCalled();
  });
});
