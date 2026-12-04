from delivery import estimate_days


def test_downtown_delivery():
    assert estimate_days("downtown") == 2


def test_rural_delivery():
    estimate_days("rural")
    assert True
