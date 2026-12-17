import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { ensureSchema } from './config/migrate.js';
import { UPLOAD_DIR } from './middleware/upload.middleware.js';
import { errorHandler } from './middleware/error.middleware.js';
import { authRouter } from './routes/auth.routes.js';
import { tradesRouter } from './routes/trades.routes.js';
import { capitalRouter } from './routes/capital.routes.js';
import { notesRouter } from './routes/notes.routes.js';

const app = express();

app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json());
app.use('/uploads', express.static(UPLOAD_DIR));

app.use('/api/auth', authRouter);
app.use('/api/trades', tradesRouter);
app.use('/api/capital', capitalRouter);
app.use('/api/notes', notesRouter);

app.use(errorHandler);

const port = process.env.PORT || 3001;
ensureSchema()
  .then(() => {
    app.listen(port, () => console.log(`API listening on http://localhost:${port}`));
  })
  .catch((err) => {
    console.error('Failed to initialize database schema:', err);
    process.exit(1);
  });
