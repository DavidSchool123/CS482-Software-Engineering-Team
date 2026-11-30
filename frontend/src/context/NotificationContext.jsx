import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

const NotificationContext = createContext({
  friendRequests: 0,
  unreadMessages: 0,
  unreadContactMessages: 0,
  gameChatUnread: 0,
  setGameChatUnread: () => {},
  refreshNotifications: () => {},
});

export function NotificationProvider({ children }) {
  const [friendRequests, setFriendRequests] = useState(0);
  const [unreadMessages, setUnreadMessages] = useState(0);
  const [unreadContactMessages, setUnreadContactMessages] = useState(0);
  const [gameChatUnread, setGameChatUnread] = useState(0);

  const refreshNotifications = useCallback(async () => {
    try {
      const response = await fetch(`${API_URL}/api/notifications`, {
        credentials: 'include',
      });
      if (!response.ok) return;
      const data = await response.json();
      setFriendRequests(Number(data.friendRequests) || 0);
      setUnreadMessages(Number(data.unreadMessages) || 0);
      setUnreadContactMessages(Number(data.unreadContactMessages) || 0);
    } catch (error) {
      console.error('Unable to refresh notifications:', error);
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    let socket;
    let retryTimer;
    let retryDelay = 1000;

    refreshNotifications();
    const pollingId = window.setInterval(refreshNotifications, 15000);

    function connect() {
      if (stopped) return;
      const endpoint = new URL(API_URL);
      endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
      endpoint.pathname = '/ws/notifications';
      socket = new WebSocket(endpoint);

      socket.onopen = () => {
        retryDelay = 1000;
      };
      socket.onmessage = (event) => {
        try {
          const update = JSON.parse(event.data);
          if (update.type === 'notifications-updated') {
            refreshNotifications();
          }
        } catch (error) {
          console.error('Received an invalid notification event:', error);
        }
      };
      socket.onclose = () => {
        if (!stopped) {
          retryTimer = window.setTimeout(connect, retryDelay);
          retryDelay = Math.min(retryDelay * 2, 10000);
        }
      };
    }

    connect();
    return () => {
      stopped = true;
      window.clearInterval(pollingId);
      window.clearTimeout(retryTimer);
      socket?.close();
    };
  }, [refreshNotifications]);

  const value = useMemo(() => ({
    friendRequests,
    unreadMessages,
    unreadContactMessages,
    gameChatUnread,
    setGameChatUnread,
    refreshNotifications,
  }), [
    friendRequests,
    unreadMessages,
    unreadContactMessages,
    gameChatUnread,
    refreshNotifications,
  ]);

  return (
    <NotificationContext.Provider value={value}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  return useContext(NotificationContext);
}
