from delivery import estimate_days

DOWNTOWN_DELIVERY_DAYS = 2


def test_downtown_delivery():
    assert estimate_days("downtown") == DOWNTOWN_DELIVERY_DAYS
