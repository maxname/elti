cask "elti" do
  version "0.1.1"
  sha256 "d44a964ff7a5eebe5b1a0669dc234ba156cb4697288a07196bf50d1322b6ce4e"

  url "https://github.com/maxname/elti/releases/download/v#{version}/Elti_#{version}_universal.dmg"
  name "Elti"
  desc "SSH client with split terminals, SFTP and port forwarding"
  homepage "https://elti.sh/"

  depends_on macos: ">= :big_sur"

  app "Elti.app"
  binary "#{appdir}/Elti.app/Contents/MacOS/elti"
end
