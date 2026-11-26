import datetime
from sqlalchemy import Column, String, Integer, DateTime, Boolean, Text, ForeignKey
from sqlalchemy.orm import relationship
from backend.app.core.database import Base

class Document(Base):
    __tablename__ = "documents"

    id = Column(String(36), primary_key=True, index=True)
    filename = Column(String(255), nullable=False)
    original_path = Column(String(512), nullable=False)
    current_path = Column(String(512), nullable=False)
    file_size = Column(Integer, default=0)
    page_count = Column(Integer, default=0)
    title = Column(String(255), nullable=True)
    author = Column(String(255), nullable=True)
    is_scanned = Column(Boolean, default=False)
    is_encrypted = Column(Boolean, default=False)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.datetime.utcnow, onupdate=datetime.datetime.utcnow)

    transactions = relationship("EditTransaction", back_populates="document", cascade="all, delete-orphan")

class EditTransaction(Base):
    __tablename__ = "edit_transactions"

    id = Column(String(36), primary_key=True, index=True)
    document_id = Column(String(36), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False)
    step = Column(Integer, nullable=False)
    action_type = Column(String(64), nullable=False)  # e.g., 'EDIT_TEXT', 'ROTATE_PAGE', 'REDACT', etc.
    description = Column(String(255), nullable=False)
    snapshot_path = Column(String(512), nullable=False)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

    document = relationship("Document", back_populates="transactions")
