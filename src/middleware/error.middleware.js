export function errorHandler(err, _req, res, _next) {
  console.error(err);
  const status = err.status || (err.name === 'MulterError' ? 400 : 500);
  const message = err.message || 'Something went wrong';
  res.status(status).json({ error: message });
}
