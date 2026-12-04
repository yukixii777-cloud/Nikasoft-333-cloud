"""Print a fresh VAPID key pair for the server's environment."""
import base64

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def encoded(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


if __name__ == "__main__":
    private = ec.generate_private_key(ec.SECP256R1())
    print("VAPID_PUBLIC_KEY=" + encoded(private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)))
    print("VAPID_PRIVATE_KEY=" + encoded(private.private_numbers().private_value.to_bytes(32, "big")))
