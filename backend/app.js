const path = require('path');
require('dotenv').config({
  path: path.join(__dirname, '.env'),
});
const express = require('express');
const cors = require('cors');
const session = require('express-session');
const mongoStore = require('connect-mongo').default;

const app = express();

// Middleware
app.use(
  cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    credentials: true,
  }),
);
app.use(express.json({ limit: '2.1mb' }));

// app.use(
//   session({
//     secret: process.env.SESSION_SECRET || 'default-secret',
//     resave: false,
//     saveUninitialized: false,
//     store: mongoStore.create({
//       mongoUrl: process.env.MONGODB_URI,
//       ttl: 60 * 60 * 24 * 7,
//     }),
//     cookie: {
//       maxAge: 1000 * 60 * 60 * 24,
//     },
//   }),
// );

const sessionConfig = {
  secret: process.env.SESSION_SECRET || 'default-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 1000 * 60 * 60 * 24,
  },
};

// MongoDB sessions outside of tests
if (process.env.NODE_ENV !== 'test') {
  sessionConfig.store = mongoStore.create({
    mongoUrl: process.env.MONGODB_URI,
    ttl: 60 * 60 * 24 * 7,
  });
}

const sessionMiddleware = session(sessionConfig);
app.locals.sessionMiddleware = sessionMiddleware;
app.use(sessionMiddleware);

// Enforce bans on existing sessions as well as at login time.
const UserDao = require('./model/UserDao');

app.use(async (req, res, next) =>  {
  const userId = req.session?.userId;

  if (!userId) return next();

  try {
    const user = await UserDao.findById(userId).select('isBanned');

    if (user?.isBanned) {
      req.session.destroy(() => {});
      res.clearCookie('connect.sid');

      return res.status(403).json({
        message: 'This account has been banned.',
      });
    }

    return next();
  } catch (error) {
    return next(error);
  }
});

const TableController = require('./controller/TableController');
const UserController = require('./controller/UserController');
const ContactController = require('./controller/ContactController');
const GameController = require('./controller/GameController');
const MessageController = require('./controller/MessageController');
const AdController = require('./controller/AdController');

// Test endpoint
app.get('/', (req, res) => {
  res.status(200).json({
    message: 'Poker Face API is running!',
  });
});

// Lobby endpoint
app.get('/api/tables', TableController.getAllTables);

//create table
app.post('/api/tables', TableController.createTable);

// Join an existing table
app.post('/api/tables/:tableId/join', TableController.joinTable);

// Leave a table
app.post('/api/tables/:tableId/leave', TableController.leaveTable);

// Heartbeat endpoint for players to indicate they are still present at the table
app.post('/api/tables/:tableId/heartbeat', TableController.heartbeat);

// Retrieve a table by ID for spectator viewing.
app.get('/api/tables/id/:tableId', TableController.getTableForSpectating);

//read table by joincode
app.get('/api/tables/:joinCode', TableController.findTableByCode);

// Submit a message to the admin
app.post('/api/contact', ContactController.submitContact);

// Search users by username
app.get('/api/users/search', UserController.searchUsers);
app.get('/api/users', UserController.getUsers);
app.get('/api/users/:userId', UserController.getProfile);
app.put('/api/users/:userId/avatar', UserController.updateAvatar);

app.get(
  '/api/admin/dashboard',
  UserController.getAdminDashboard,
);

app.get(
  '/api/admin/tables/:tableId',
  UserController.getAdminTable,
);

app.patch(
  '/api/admin/users/:userId',
  UserController.adminUpdateUser,
);

app.get(
  '/api/admin/users/:userId',
  UserController.getAdminUserDetails,
);

// Send a friend request
app.post('/api/friends/request', UserController.sendFriendRequest);

// Get friend requests for a user
app.get('/api/friends/requests/:userId', UserController.getFriendRequests);

// Respond to a friend request
app.post(
  '/api/friends/requests/:userId/:requestId',
  UserController.respondToFriendRequest,
);

// PATCH endpoint for responding to a friend request
app.patch(
  '/api/friends/requests/:userId/:requestId',
  UserController.respondToFriendRequest,
);

// Get friends for a user
app.get('/api/friends/:userId', UserController.getFriends);
app.delete('/api/friends/:userId/:friendId', UserController.removeFriend);

// Private messages are limited to the authenticated user and their friends.
app.get('/api/messages/:friendId', MessageController.getConversation);
app.post('/api/messages', MessageController.createMessage);
app.patch('/api/messages/:messageId', MessageController.updateMessage);
app.delete('/api/messages/:messageId', MessageController.deleteMessage);

// Get sent friend requests for a user
app.get('/api/friends/sent/:userId', UserController.getSentFriendRequests);

app.post('/api/accounts', UserController.userCreateUpdate);
app.post('/api/accounts/login', UserController.login);
app.get('/api/accounts/me', UserController.loggedUser);
app.post('/api/accounts/logout', UserController.logout);
app.delete('/api/accounts/me', UserController.userDelete);

app.post('/api/accounts/forgotPassword', UserController.forgotPassword);
app.post('/api/accounts/resetPassword', UserController.resetPassword);

app.get('/api/leaderboard', UserController.getLeaderboard);
app.get('/api/notifications', UserController.getNotifications);

// Start a new Seven-Card Stud game
app.post('/api/tables/:tableId/start', GameController.startGame);

// Retrieve an existing game and its visible cards
app.get('/api/games/:gameId', GameController.getGame);

// Player betting actions: fold, check, call, bet, raise
app.post('/api/games/:gameId/action', GameController.performBettingAction);

// Guest login endpoint
app.post('/api/guest/login', UserController.guestLogin);

// Advertisement routes
app.get('/api/advertisements', AdController.getAllAdvertisements);
app.get(
  '/api/advertisements/placement/:placement',
  AdController.getActiveAdvertisements,
);
app.get('/api/advertisements/:id', AdController.getAdvertisement);

app.post('/api/advertisements', AdController.createAdvertisement);
app.put('/api/advertisements/:id', AdController.updateAdvertisement);
app.delete('/api/advertisements/:id', AdController.deleteAdvertisement);

module.exports = app;
