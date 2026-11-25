from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict


class Health(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: Literal["ok"]


app = FastAPI(title="OqyAI API", version="0.1.0")


@app.get("/healthz")
def health() -> Health:
    return Health(status="ok")
