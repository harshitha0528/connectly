# Connectly

A real-time chat application: one-to-one messages, group chats, file sharing, live typing and online status, and read receipts.

## Tech stack

- **Frontend:** Vue 3, Vite, Pinia, Vue Router, Tailwind CSS, Axios, Socket.IO client
- **Backend:** Node.js, Express 5, Socket.IO, Prisma 7, JWT, bcryptjs, multer, helmet
- **Database:** PostgreSQL

## Features

- Registration and login with JWT authentication
- User list with search
- One-to-one and group conversations (admin and member roles)
- Real-time messages, edits and deletes over Socket.IO
- Edit a message within 15 minutes of sending; delete for everyone at any time
- Online/offline status and typing indicators
- Read receipts (✓ sent, ✓✓ read) in one-to-one chats, and unread badges
- File sharing (images, PDF, text, Word, Excel, PowerPoint; max 10 MB) with a private in-app viewer
- Older messages load as you scroll up
- Rate limiting on login and registration, input validation, security headers

## Project structure

```
connectly/
├── backend/
│   ├── prisma/             schema.prisma and migrations
│   ├── uploads/            uploaded files (created automatically, not in Git)
│   └── src/
│       ├── config/         prisma client, upload settings
│       ├── controllers/    request logic
│       ├── middleware/     auth check, file upload
│       ├── routes/         API endpoints
│       ├── sockets/        Socket.IO server (login check, presence, typing)
│       ├── app.js          Express setup
│       └── server.js       starts the HTTP and socket server
└── frontend/
    └── src/
        ├── components/chat/   message attachment viewer
        ├── router/            pages and login guard
        ├── services/          API and socket helpers
        ├── stores/            Pinia auth store
        └── views/             Login, Register and Chat pages
```

## Requirements

- Node.js 22 or newer
- PostgreSQL (with pgAdmin if you like a GUI)

## Setup

### 1. Database

Create an empty PostgreSQL database named `connectly_db`.

### 2. Backend

```
cd backend
npm install
```

Copy `.env.example` to `.env` and fill in your values:

```
PORT=5000
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/connectly_db?schema=public"
JWT_SECRET=a_long_random_string
CLIENT_URL=http://localhost:5173
JWT_EXPIRES_IN=1d
```

Create the tables and the Prisma client:

```
npx prisma migrate dev
npx prisma generate
```

Start the backend (http://localhost:5000):

```
npm run dev
```

### 3. Frontend

In a second terminal:

```
cd frontend
npm install
npm run dev
```

Open http://localhost:5173.

> Restart the backend after changing `.env`; nodemon does not watch it.

## API overview

All routes except register and login need the header `Authorization: Bearer <token>`.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/register` | Create an account |
| POST | `/api/auth/login` | Log in and get a token |
| GET | `/api/auth/me` | Current user |
| GET | `/api/users?search=` | List other users |
| GET | `/api/conversations` | My conversations with last message and unread count |
| POST | `/api/conversations` | Start or get a one-to-one chat (`{ userId }`) |
| POST | `/api/conversations/group` | Create a group (`{ name, memberIds }`) |
| POST | `/api/conversations/:id/members` | Add members (admin) |
| DELETE | `/api/conversations/:id/members/:userId` | Remove a member (admin) |
| POST | `/api/conversations/:id/leave` | Leave a group |
| POST | `/api/conversations/:id/read` | Mark a conversation as read |
| GET | `/api/conversations/:id/messages?before=` | Message history (30 per page) |
| POST | `/api/conversations/:id/messages` | Send a message, optionally with one file |
| PATCH | `/api/conversations/:id/messages/:messageId` | Edit (within 15 minutes) |
| DELETE | `/api/conversations/:id/messages/:messageId` | Delete for everyone |
| GET | `/api/conversations/:id/attachments/:attachmentId` | Download a file (members only) |

## Socket events

The browser connects with `auth: { token }`.

| Event | Direction | Meaning |
|---|---|---|
| `message:new` | server → client | A message was sent |
| `message:updated` | server → client | A message was edited or deleted |
| `typing` | both | Someone started or stopped typing |
| `presence:list`, `presence:online`, `presence:offline` | server → client | Who is online |
| `conversation:read` | server → client | The other person read the chat |
| `conversation:new`, `conversation:updated`, `conversation:removed` | server → client | Group changes |

## Notes

- Online status lives in server memory, so it resets when the backend restarts.
- Uploaded files are private: only members of the conversation can download them.
- Rate-limit counters also reset on a backend restart.