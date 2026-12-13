class APIError(Exception):
    """An error whose message is safe and useful to show the user."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status
