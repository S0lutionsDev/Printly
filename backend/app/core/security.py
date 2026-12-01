import uuid
import bcrypt
from jose import jwt
from datetime import datetime, timedelta, timezone
from app.core.config import settings
import secrets

ALGORITHM = "HS256"

# Dummy hash precalculado para verificación en tiempo constante ante usuarios inexistentes (SEC-06)
DUMMY_PASSWORD_HASH = bcrypt.hashpw(b"dummy_timing_salt_pass_1234", bcrypt.gensalt()).decode("utf-8")

def get_password_hash(password: str) -> str:
    pwd_bytes = password.encode("utf-8")[:72]
    salt = bcrypt.gensalt()
    return bcrypt.hashpw(pwd_bytes, salt).decode("utf-8")

def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        pwd_bytes = plain_password.encode("utf-8")[:72]
        return bcrypt.checkpw(pwd_bytes, hashed_password.encode("utf-8"))
    except Exception:
        return False

def verify_password_constant_time(plain_password: str, hashed_password: str | None) -> bool:
    """
    Verifica la contraseña garantizando tiempo constante (SEC-06).
    Si hashed_password es None (usuario no existe), calcula contra DUMMY_PASSWORD_HASH.
    """
    target_hash = hashed_password if hashed_password else DUMMY_PASSWORD_HASH
    is_valid = verify_password(plain_password, target_hash)
    return is_valid and (hashed_password is not None)

def create_access_token(data: dict, expires_delta: timedelta = None) -> str:
    to_encode = data.copy()
    now_utc = datetime.now(timezone.utc)
    if expires_delta:
        expire = now_utc + expires_delta
    else:
        expire = now_utc + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    
    to_encode.update({
        "exp": expire,
        "iat": now_utc,
        "jti": uuid.uuid4().hex
    })
    encoded_jwt = jwt.encode(to_encode, settings.SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def generate_verification_token() -> str:
    return secrets.token_urlsafe(32)
