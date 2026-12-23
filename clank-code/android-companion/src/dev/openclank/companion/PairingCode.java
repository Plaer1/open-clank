package dev.openclank.companion;

final class PairingCode {
    static String[] parse(String text) {
        if (text == null || text.length() > 300) return null;
        String[] fields = text.split("\n", -1);
        if (fields.length != 3 || !fields[0].equals("openclank-pair-v1")
                || !DeviceClient.validOrigin(fields[1]) || !fields[2].matches("[A-HJ-NP-Z2-9]{10}")) return null;
        return fields;
    }
}
