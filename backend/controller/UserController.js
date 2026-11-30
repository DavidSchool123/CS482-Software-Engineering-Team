const UserDao = require('../model/UserDao');
const TableDao = require('../model/TableDao');
const GameDao = require('../model/GameDao');
const passUtil = require('../util/PasswordUtil.js');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const MessageEvents = require('../service/MessageEvents');
const { sendEmail } = require('../service/EmailService');
const MessageDao = require('../model/MessageDao');
const ContactDao = require('../model/ContactDao');

async function userCreateUpdate(req, res) {
  let username = req.body.username;
  let email = req.body.email;
  let password = req.body.password;
  let confirmPassword = req.body.confirmPassword;
  let id = req.body._id;

  if (!id) {
    // create new user if the id doesn't exists
    if (!username || !email || !password || !confirmPassword) {
      return res.status(400).json({
        message: 'All fields are required.',
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({
        message: 'Passwords do not match.',
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters.',
      });
    }

    const existingEmail = await UserDao.findUserByEmail(email);

    if (existingEmail) {
      return res.status(409).json({
        message: 'Email is already registered.',
      });
    }

    const existingUsername = await UserDao.findUserByUsername(username);

    if (existingUsername) {
      return res.status(409).json({
        message: 'Username is already taken.',
      });
    }

    const hashedPassword = passUtil.hashPassword(password);

    const newUser = {
      username,
      email,
      password: hashedPassword,
      friends: [],
    };

    const user = await UserDao.createUser(newUser);
    req.session.userId = user._id.toString();
    return res.status(201).json({
      message: 'User created successfully.',
      user,
    });
  } else {
    // update existing user
    const updatedUser = {
      username: req.body.username,
      email: req.body.email,
      password: req.body.password
        ? passUtil.hashPassword(req.body.password)
        : undefined,
      friends: req.body.friends,
    };

    req.session.userId = id;
    res.json(await UserDao.updateUser(id, updatedUser));
  }
}

async function userDelete(req, res) {
  const userId = req.session.userId;

  if (!userId) {
    return res.status(401).json({
      message: 'You must be logged in to delete your account.',
    });
  }

  try {
    const MessageDao = require('../model/MessageDao');
    await MessageDao.deleteMany({
      $or: [{ sender: userId }, { recipient: userId }],
    });
    const user = await UserDao.deleteUser(userId);

    if (!user) {
      return res.status(404).json({
        message: 'User not found.',
      });
    }

    MessageEvents.publish({ type: 'user-logged-out', userId });
    req.session.destroy((error) => {
      if (error) {
        return res.status(500).json({
          message: 'Account deleted, but failed to end the session.',
        });
      }

      res.clearCookie('connect.sid');

      return res.status(200).json({
        message: 'Account deleted successfully.',
      });
    });
  } catch (error) {
    return res.status(500).json({
      message: 'Failed to delete user.',
    });
  }
}

async function login(req, res) {
  let plogin = req.body.txt_login;
  let user = await UserDao.findUserByLogin(plogin);

  if (user == null) {
    return res.status(401).json({
      message: 'Invalid username/email or password.',
    });
  }

  if (user.isBanned) {
    return res.status(403).json({
      message: 'This account has been banned.',
    });
  }

  if (passUtil.comparePassword(req.body.txt_pass, user.password)) {
    console.log('Login successful');

    req.session.userId = user._id.toString();

    return res.status(200).json({
      message: 'Login successful.',
    });
  }

  return res.status(401).json({
    message: 'Invalid username/email or password.',
  });
}

async function loggedUser(req, res) {
  if (!req.session.userId) {
    return res.status(401).json({
      message: 'You are not logged in.',
    });
  }

  const user = await UserDao.getProfile(req.session.userId);

  if (!user) {
    return res.status(404).json({
      message: 'User not found.',
    });
  }

  return res.status(200).json(user);
}

async function logout(req, res) {
  const userId = req.session?.userId;
  req.session.destroy((error) => {
    if (error) {
      return res.status(500).json({
        message: 'Unable to log out.',
      });
    }

    if (userId) {
      MessageEvents.publish({ type: 'user-logged-out', userId });
    }
    res.clearCookie('connect.sid');
    return res.status(200).json({
      message: 'Logged out successfully.',
    });
  });
}

async function forgotPassword(req, res) {
  try {
    const { email } = req.body;

    const response = {
      message:
        'If an account exists with that email, a reset link has been sent.',
    };

    if (!email || typeof email !== 'string') {
      return res.status(200).json(response);
    }

    const user = await UserDao.findUserByEmail(email);

    if (!user) {
      return res.status(200).json(response);
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto
      .createHash('sha256')
      .update(resetToken)
      .digest('hex');

    const expires = new Date(Date.now() + 15 * 60 * 1000);
    await UserDao.setPasswordResetToken(user._id, tokenHash, expires);
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    const resetLink = `${frontendUrl}/resetPassword?token=${resetToken}`;

    await sendEmail({
      to: user.email,
      subject: 'Poker Face - Password Reset',
      html: `
                <h2>Password Reset Request</h2>
                <p>We received a request to reset your Poker Face password.</p>
                <p>Click the link below to choose a new password:</p>
                <a href="${resetLink}">Reset My Password</a>
                <p>This link expires in 15 minutes.</p>
                <p>If you did not request this, you can ignore this email.</p>
            `,
    });

    return res.status(200).json(response);
  } catch (error) {
    console.error('Forgot password error:', error);

    return res.status(500).json({
      message: 'Unable to process your password reset request.',
    });
  }
}

async function resetPassword(req, res) {
  try {
    const { token, password, confirmPassword } = req.body;

    if (!token || !password || !confirmPassword) {
      return res.status(400).json({
        message: 'All fields are required.',
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({
        message: 'Passwords do not match.',
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        message: 'Password must be at least 6 characters.',
      });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const user = await UserDao.findUserByResetToken(tokenHash);

    if (!user) {
      return res.status(400).json({
        message: 'This password-reset link is invalid or has expired.',
      });
    }

    const hashedPassword = passUtil.hashPassword(password);
    await UserDao.updatePasswordAndClearResetToken(user._id, hashedPassword);

    return res.status(200).json({
      message: 'Your password has been reset successfully.',
    });
  } catch (error) {
    console.error('Reset password error:', error);

    return res.status(500).json({
      message: 'Unable to reset your password.',
    });
  }
}

async function adminCheck(req) {
  const userId = req.session?.userId;

  if (!userId) {
    return false;
  }

  const user = await UserDao.findById(userId);

  return user?.isAdmin === true;
}

async function getUsers(req, res) {
  try {
    if (await adminCheck(req)) {
      const users = await UserDao.readAll();
      return res.status(200).json(users);
    } else {
      return res.status(403).json({
        message: 'You are not authorized to view all users.',
      });
    }
  } catch (error) {
    console.error('Error retrieving users:', error);

    return res.status(500).json({
      message: 'Failed to retrieve users.',
    });
  }
}

async function getAdminDashboard(req, res) {
  try {
    if (!(await adminCheck(req))) {
      return res.status(403).json({
        message: 'Admin access required.',
      });
    }

    const [users, tables] = await Promise.all([
      UserDao.readAll(),
      TableDao.findAll(),
    ]);

    const Game = GameDao.GameModel;

    const gameCounts = await Game.aggregate([
      {
        $group: {
          _id: '$Status',
          count: { $sum: 1 },
        },
      },
    ]);

    const gameStatusCounts = Object.fromEntries(
      gameCounts.map((item) => [item._id, item.count])
    );

    const now = Date.now();

    const activeTables = tables.filter((table) =>
      ['Waiting', 'In Progress'].includes(table.Status)
    );

    const recentUsers = users.filter(
      (user) =>
        user.createdAt &&
        now - new Date(user.createdAt).getTime() <=
          7 * 86400000
    );

    const players = users.map((user) => {
      const stats = user.stats || {};
      const gamesPlayed = stats.gamesPlayed || 0;
      const wins = stats.wins || 0;
      const losses = stats.losses || 0;

      return {
        _id: user._id,
        username: user.username,
        email: user.email || '',
        userType: user.userType,
        isAdmin: !!user.isAdmin,
        isBanned: !!user.isBanned,
        joined: user.createdAt || null,

        // Current player statistics
        wins,
        losses,
        gamesPlayed,
        winRate: gamesPlayed ? wins / gamesPlayed : 0,
        totalChipsWon: stats.totalChipsWon || 0,
        netWinnings: stats.netWinnings || 0,
      };
    });

    const playerSort = (key) =>
      [...players].sort(
        (a, b) => (b[key] || 0) - (a[key] || 0)
      );

    const monitoredTables = tables.map((table) => ({
      _id: table._id,
      name: table.Name,
      players: table.UserIds?.length || 0,
      bots: table.BotCount || 0,
      capacity: table.Capacity,
      status: table.Status,
      createdAt: table.createdAt || null,
      gameId: table.CurrentGameID || null,
    }));

    return res.status(200).json({
      metrics: {
        registeredUsers: users.length,

        activePlayers: activeTables.reduce(
          (sum, table) =>
            sum + (table.UserIds?.length || 0),
          0
        ),

        gamesPlayed: Object.values(gameStatusCounts)
          .reduce((sum, count) => sum + count, 0),

        newSignups: recentUsers.length,
      },

      users: players,

      playerStatistics: {
        topPlayers: playerSort('wins'),
        mostGamesPlayed: playerSort('gamesPlayed'),

        highestWinRate: [...players].sort(
          (a, b) => b.winRate - a.winRate
        ),
      },

      games: monitoredTables,
      gameStatusCounts,
    });
  } catch (error) {
    console.error('Admin dashboard data error:', error);

    return res.status(500).json({
      message: 'Failed to load admin dashboard data.',
    });
  }
}

async function getAdminTable(req, res) {
  try {
    if (!(await adminCheck(req))) {
      return res.status(403).json({
        message: 'Admin access required.',
      });
    }

    const { tableId } = req.params;

    const table = await TableDao.findById(tableId);

    if (!table) {
      return res.status(404).json({
        message: 'Table not found.',
      });
    }

    let game = null;

    if (table.CurrentGameID) {
      game = await GameDao.findById(table.CurrentGameID);
    }

    // Resolve player IDs to usernames where possible.
    const tablePlayerIds = (table.UserIds || []).map(
      (id) => id.toString()
    );

    const gamePlayerIds = (game?.Players || []).map(
      (player) => player.PlayerId
    );

    const allPlayerIds = [
      ...new Set([...tablePlayerIds, ...gamePlayerIds]),
    ];

    const playerNames = {};

    await Promise.all(
      allPlayerIds.map(async (playerId) => {
        try {
          const user = await UserDao.findById(playerId)
            .select('username');

          if (user) {
            playerNames[playerId] = user.username;
          }
        } catch {
          // Guests and bots may not have MongoDB user records.
        }
      })
    );

    const stacks = table.PlayerStacks || [];

    const players = (game?.Players || []).map((player) => {
      const stack = stacks.find(
        (item) => item.PlayerId === player.PlayerId
      );

      return {
        playerId: player.PlayerId,
        username:
          playerNames[player.PlayerId] ||
          player.PlayerId,
        chips: stack?.Chips ?? 0,
        cards: player.Cards || [],
        hasFolded: !!player.HasFolded,
        totalContribution: player.TotalContribution || 0,
        roundContribution: player.RoundContribution || 0,
        hasActed: !!player.HasActed,
      };
    });

    // Include seated players who aren't in the current game document.
    for (const playerId of tablePlayerIds) {
      if (
        !players.some(
          (player) => player.playerId === playerId
        )
      ) {
        const stack = stacks.find(
          (item) => item.PlayerId === playerId
        );

        players.push({
          playerId,
          username: playerNames[playerId] || playerId,
          chips: stack?.Chips ?? 0,
          cards: [],
          hasFolded: false,
          totalContribution: 0,
          roundContribution: 0,
          hasActed: false,
        });
      }
    }

    return res.status(200).json({
      table: {
        _id: table._id,
        name: table.Name,
        capacity: table.Capacity,
        status: table.Status,
        isPublic: table.IsPublic,
        level: table.Level,
        botCount: table.BotCount,
        createdAt: table.createdAt,
        players,
      },

      game: game
        ? {
            _id: game._id,
            status: game.Status,
            street: game.Street,
            pot: game.Pot,
            ante: game.Ante,
            bringIn: game.BringIn,
            currentBet: game.CurrentBet,
            currentTurnPlayerId: game.CurrentTurnPlayerId,
            currentTurnUsername:
              playerNames[game.CurrentTurnPlayerId] ||
              game.CurrentTurnPlayerId,
            winnerIds: game.WinnerIds || [],
            completedAt: game.CompletedAt,
          }
        : null,
    });
  } catch (error) {
    console.error('Admin table observation error:', error);

    return res.status(500).json({
      message: 'Failed to load table details.',
    });
  }
}

async function getAdminUserDetails(req, res) {
  try {
    if (!(await adminCheck(req))) {
      return res.status(403).json({
        message: 'Admin access required.',
      });
    }

    const user = await UserDao.getProfile(req.params.userId);

    if (!user) {
      return res.status(404).json({
        message: 'User not found.',
      });
    }

    return res.status(200).json(user);
  } catch (error) {
    console.error('Admin user details error:', error);

    return res.status(500).json({
      message: 'Failed to load user details.',
    });
  }
}

async function adminUpdateUser(req, res) {
  try {
    if (!(await adminCheck(req))) {
      return res.status(403).json({
        message: 'Admin access required.',
      });
    }

    const body = req.body || {};
    const allowedFields = ['isAdmin', 'isBanned'];
    const fields = Object.keys(body);

    if (
      fields.length === 0 ||
      fields.some((field) => !allowedFields.includes(field)) ||
      fields.some((field) => typeof body[field] !== 'boolean')
    ) {
      return res.status(400).json({
        message: 'Provide a valid admin or ban status update.',
      });
    }


    const { userId } = req.params;
    const actingAdminId = req.session.userId;

    const target = await UserDao.findById(userId);

    if (!target) {
      return res.status(404).json({
        message: 'User not found.',
      });
    }

    if (
      target._id.toString() === actingAdminId &&
      (
        body.isAdmin === false ||
        body.isBanned === true
      )
    ) {
      return res.status(400).json({
        message: 'You cannot remove your own admin role or ban yourself.',
      });
    }

    if (typeof body.isAdmin === 'boolean') {
      await UserDao.setAdminStatus(
        userId,
        body.isAdmin
      );
    }

    if (typeof body.isBanned === 'boolean') {
      await UserDao.setBanStatus(
        userId,
        body.isBanned
      );
    }

    const updated = await UserDao.findById(userId).select(
      '_id username email isAdmin isBanned userType stats createdAt'
    );

    if (body.isBanned === true) {
      MessageEvents.publish({
        type: 'user-logged-out',
        userId: userId.toString(),
      });
    }

    return res.status(200).json(updated);
  } catch (error) {
    console.error('Admin user update error:', error);

    return res.status(500).json({
      message: 'Failed to update user.',
    });
  }
}

async function getProfile(userId) {
  const user = await UserDao.findById(userId).select(
    '_id username email friends avatar userType chipBalance isAdmin stats',
  );

  if (!user) {
    return null;
  }

  return {
    _id: user._id,
    username: user.username,
    email: user.email,
    friendCount: user.friends.length,
    avatar: user.avatar || '',
    userType: user.userType,
    chipBalance: user.chipBalance,
    isAdmin: user.isAdmin,
    stats: user.stats || {
      wins: 0,
      losses: 0,
      gamesPlayed: 0,
      totalChipsWon: 0,
      netWinnings: 0,
    },
  };
}

async function updateAvatar(req, res) {
  const { avatar } = req.body;

  if (
    typeof avatar !== 'string' ||
    (avatar !== '' &&
      !/^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(
        avatar,
      ))
  ) {
    return res.status(400).json({
      message: 'Avatar must be a PNG, JPEG, GIF, or WebP image.',
    });
  }

  if (avatar.length > 2_100_000) {
    return res.status(413).json({
      message: 'Avatar image is too large.',
    });
  }

  try {
    const user = await UserDao.updateAvatar(req.params.userId, avatar);

    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    return res.status(200).json({
      message: 'Profile avatar saved.',
      avatar: user.avatar || '',
    });
  } catch (error) {
    if (error.name === 'CastError') {
      return res.status(400).json({ message: 'Invalid user ID.' });
    }

    return res.status(500).json({
      message: 'Could not save the profile avatar.',
    });
  }
}

async function searchUsers(req, res) {
  try {
    const username = req.query.username?.trim();

    if (!username) {
      return res.status(400).json({
        message: 'Please enter a username',
      });
    }

    const users = await UserDao.searchByUsername(username);

    res.status(200).json(users);
  } catch (error) {
    res.status(500).json({
      message: 'Failed to search users',
    });
  }
}

async function getNotifications(req, res) {
  const userId = req.session?.userId;
  if (!userId) {
    return res.status(401).json({ message: 'You must be logged in.' });
  }

  try {
    const requests = await UserDao.getFriendRequests(userId);
    const unreadMessages = await MessageDao.countUnread(
      new mongoose.Types.ObjectId(userId),
    );
    const user = await UserDao.findById(userId);
    const unreadContactMessages = user?.isAdmin
      ? await ContactDao.countUnread()
      : 0;

    return res.status(200).json({
      friendRequests: requests.length,
      unreadMessages,
      unreadContactMessages,
    });
  } catch (error) {
    console.error('Notification summary failed:', error);
    return res.status(500).json({
      message: 'Unable to load notifications.',
    });
  }
}

// Send a friend request
async function sendFriendRequest(req, res) {
  try {
    const { senderId, receiverId } = req.body;

    if (!senderId || !receiverId) {
      return res.status(400).json({
        message: 'Sender and receiver are required',
      });
    }

    const result = await UserDao.sendFriendRequest(senderId, receiverId);
    MessageEvents.publish({
      type: 'friend-request-created',
      userId: receiverId,
    });

    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
}

async function getFriendRequests(req, res) {
  try {
    const { userId } = req.params;

    const requests = await UserDao.getFriendRequests(userId);

    res.status(200).json(requests);
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
}

async function respondToFriendRequest(req, res) {
  try {
    const { userId, requestId } = req.params;
    const { action } = req.body;

    if (!['accept', 'decline'].includes(action)) {
      return res.status(400).json({
        message: 'Action must be accept or decline',
      });
    }

    const result = await UserDao.respondToFriendRequest(
      userId,
      requestId,
      action,
    );
    MessageEvents.publish({
      type: 'friend-request-updated',
      userId,
    });

    res.status(200).json(result);
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
}

async function getFriends(req, res) {
  try {
    const { userId } = req.params;

    const friends = await UserDao.getFriends(userId);

    res.status(200).json(friends);
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
}

async function removeFriend(req, res) {
  try {
    const result = await UserDao.removeFriend(
      req.params.userId,
      req.params.friendId,
    );

    return res.status(200).json(result);
  } catch (error) {
    if (error.name === 'CastError') {
      return res.status(400).json({ message: 'Invalid user ID.' });
    }

    const status = error.message === 'User not found' ? 404 : 400;
    return res.status(status).json({ message: error.message });
  }
}

async function getSentFriendRequests(req, res) {
  try {
    const { userId } = req.params;

    const requests = await UserDao.getSentFriendRequests(userId);

    res.status(200).json(requests);
  } catch (error) {
    res.status(400).json({
      message: error.message,
    });
  }
}

async function guestLogin(req, res) {
  try {
    const guest = await UserDao.createUser({
      username: `Guest_${crypto.randomUUID()}`,
      userType: 'guest',
    });

    req.session.userId = guest._id.toString();

    return res.status(201).json({
      message: 'Guest session created successfully',
      user: {
        id: guest._id,
        username: guest.username,
        userType: guest.userType,
      },
    });
  } catch (error) {
    console.error('Error creating guest:', error);

    return res.status(500).json({
      error: 'Unable to create guest session',
    });
  }
}

async function getCurrentUser(req, res) {
  try {
    const userId = req.session?.userId;

    if (!userId) {
      return res.status(401).json({
        message: 'Not logged in',
      });
    }

    const user = await UserDao.findById(userId).select(
      '_id username userType chipBalance isAdmin',
    );

    if (!user) {
      return res.status(404).json({
        message: 'User not found',
      });
    }

    return res.status(200).json({
      id: user._id.toString(),
      username: user.username,
      userType: user.userType,
      chipBalance: user.chipBalance,
      isAdmin: user.isAdmin,
    });
  } catch (error) {
    console.error('Error retrieving current user:', error);

    return res.status(500).json({
      message: 'Unable to retrieve current user',
    });
  }
}

async function getLeaderboard(req, res) {
    try {
        const userId = req.session?.userId;

        if (!userId) {
            return res.status(401).json({
                message: 'You must be logged in to view the leaderboard.'
            });
        }

        const sortBy = req.query.sortBy === 'netWinnings'
            ? 'netWinnings'
            : 'winRate';

        const offset = Math.max(
            0,
            parseInt(req.query.offset, 10) || 0
        );

        const limit = 50;

        const result = await UserDao.getLeaderboard(
            userId,
            sortBy,
            offset,
            limit
        );

        return res.status(200).json(result);
    } catch (error) {
        console.error('Error retrieving leaderboard:', error);

        return res.status(500).json({
            message: 'Unable to retrieve leaderboard.'
        });
    }
}

module.exports = {
  userCreateUpdate,
  userDelete,
  getUsers,
  getProfile,
  updateAvatar,
  searchUsers,
  sendFriendRequest,
  getFriendRequests,
  respondToFriendRequest,
  getFriends,
  removeFriend,
  getSentFriendRequests,
  login,
  loggedUser,
  logout,
  forgotPassword,
  resetPassword,
  adminCheck,
  removeFriend,
  guestLogin,
  getCurrentUser,
  getLeaderboard,
  getAdminDashboard,
  adminUpdateUser,
  getAdminTable,
  getAdminUserDetails,
  getNotifications,
};
