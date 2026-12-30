"""Why a model call failed, in words a person can use. Kept out of model.py, which the relay copies byte for byte."""

from .model import ModelError

_IN_WORDS = {"timeout": "the model took too long to answer", "refusal": "the model would not answer",
             "rate_limited": "the model service is busy", "overloaded": "the model service is busy",
             "invalid_output": "the model's answer came back in a form we could not use",
             "truncated": "the model's answer was cut short"}


def why_in_words(e) -> str:
    """Why a call failed, in words a person can use: never the provider's text or an exception's name."""
    if isinstance(e, ModelError):
        return _IN_WORDS.get(e.kind, "we could not reach the model")
    return "something went wrong on our side"
