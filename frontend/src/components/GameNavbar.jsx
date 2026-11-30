
import { useState } from 'react';
import { NavLink, Link, useNavigate } from 'react-router-dom';
import './GameNavbar.css';
import { useNotifications } from '../context/NotificationContext';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

function GameNavbar() {
  const navigate = useNavigate();
  const {
    friendRequests,
    unreadMessages,
    unreadContactMessages,
    gameChatUnread,
  } = useNotifications();

  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  async function handleLogout() {
    if (loggingOut) return;

    setLoggingOut(true);
    setLogoutError('');

    try {
      const response = await fetch(`${API_URL}/api/accounts/logout`, {
        method: 'POST',
        credentials: 'include',
      });

      if (!response.ok) {
        throw new Error('Failed to log out');
      }

      navigate('/', { replace: true });
    } catch (error) {
      console.error('Logout error:', error);
      setLogoutError('Unable to log out. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <nav className="navbar game-navbar" aria-label="Game navigation">
      <Link to="/lobby" className="navbar-logo">
        ♛ POKER FACE
      </Link>

      <div className="navbar-links">
        <NavLink to="/lobby">Lobby</NavLink>
        <NavLink to="/profile">
          Profile
          {unreadContactMessages > 0 && (
            <span className="navbar-notification-badge" aria-label={`${unreadContactMessages} unread contact submissions`}>
              {unreadContactMessages > 99 ? '99+' : unreadContactMessages}
            </span>
          )}
        </NavLink>
        <NavLink to="/friends">
          Friends
          {friendRequests > 0 && (
            <span className="navbar-notification-badge" aria-label={`${friendRequests} friend requests`}>
              {friendRequests > 99 ? '99+' : friendRequests}
            </span>
          )}
        </NavLink>
        <NavLink to='/leaderboard'>Leaderboard</NavLink>
        <NavLink to="/messages">
          Messages
          {unreadMessages > 0 && (
            <span className="navbar-notification-badge" aria-label={`${unreadMessages} unread messages`}>
              {unreadMessages > 99 ? '99+' : unreadMessages}
            </span>
          )}
        </NavLink>
        <NavLink to="/tutorial" state={{ gameNavbar: true }}>
          How to Play
        </NavLink>
      </div>

      <div className="game-navbar-actions">
        <button
          type="button"
          className="game-logout-btn"
          onClick={handleLogout}
          disabled={loggingOut}
        >
          {loggingOut ? 'Logging Out...' : 'Log Out'}
        </button>

        {logoutError && (
          <span role="alert" className="logout-error">
            {logoutError}
          </span>
        )}
      </div>
    </nav>
  );
}

export default GameNavbar;
