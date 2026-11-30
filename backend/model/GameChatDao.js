const mongoose = require('mongoose');

const gameChatMessageSchema = new mongoose.Schema(
  {
    gameId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Game',
      required: true,
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    senderName: {
      type: String,
      required: true,
      maxlength: 100,
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
  },
  { timestamps: true },
);

gameChatMessageSchema.index({ gameId: 1, createdAt: 1 });

const GameChatMessage =
  mongoose.models.GameChatMessage ||
  mongoose.model('GameChatMessage', gameChatMessageSchema);

exports.createMessage = function(gameId, senderId, senderName, content) {
  return GameChatMessage.create({
    gameId,
    senderId,
    senderName,
    content,
  });
};

exports.listRecent = async function(gameId, limit = 50) {
  const messages = await GameChatMessage.find({ gameId })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();

  return messages.reverse();
};

exports.GameChatMessage = GameChatMessage;
