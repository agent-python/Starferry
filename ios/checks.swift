precondition(Destination("https://remote.example.org") != nil)
precondition(Destination("https://remote.example.org:8443/#id=123456789&key=12345678") != nil)
for raw in ["http://remote.example.org", "https://user@example.org", "https://example.org/host",
            "https://example.org/?key=12345678", "https://example.org/#id=123456789&id=123456789",
            "https://example.org/#id=000000000", "https://example.org/#id=123456789&key=bad"] {
    precondition(Destination(raw) == nil)
}

precondition(Destination("https://office.example:43826/#id=123456789&key=12345678")?.serverOnly == "https://office.example:43826/")
let expiry = Date(timeIntervalSince1970: 1800000000)
let profile = try PropertyListSerialization.data(fromPropertyList: ["ExpirationDate": expiry], format: .xml, options: 0)
precondition(ProfileExpiry.read(Data([0xff]) + profile + Data([0xff])) == expiry)
precondition(ProfileExpiry.read(Data("<plist>".utf8)) == nil)
precondition(ProfileExpiry.read(Data()) == nil)
