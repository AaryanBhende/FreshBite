import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'freshbite_secret_key_123';

export const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Access denied. No token provided.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(403).json({ error: 'Invalid or expired token.' });
  }
};

export const verifyAdmin = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && req.user.role === 'admin') {
      next();
    } else {
      res.status(403).json({ error: 'Access denied. Admin privileges required.' });
    }
  });
};

export const verifyDriver = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && req.user.role === 'driver') return next();
    return res.status(403).json({ error: 'Access denied. Driver privileges required.' });
  });
};

export const verifyKitchen = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && req.user.role === 'kitchen') return next();
    return res.status(403).json({ error: 'Access denied. Kitchen privileges required.' });
  });
};

export const verifyOperator = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && req.user.role === 'operator') return next();
    return res.status(403).json({ error: 'Access denied. Operator privileges required.' });
  });
};

export const verifyWaiter = (req, res, next) => {
  verifyToken(req, res, () => {
    if (req.user && req.user.role === 'waiter') return next();
    return res.status(403).json({ error: 'Access denied. Waiter privileges required.' });
  });
};

export const optionalAuth = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      req.user = decoded;
    } catch (err) {
      // If token is invalid or expired, continue without req.user
    }
  }
  next();
};
